"use client";
// A resumable sync driver for one source: one provider page per request, honoring retry times. Each
// source has its own status and error, so a problem with one never blocks another.

import { ApiError, get, OfflineError, post } from "./api";
import { loadMe, reloadLoadedMedia, type ConnectionId, type Me, type SyncStatus } from "./library";
import { reloadShelves } from "./shelves";

type SyncResponse = SyncStatus & { connected?: false };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function syncDriver(source: ConnectionId) {
  const path = `/api/sync/${source}`;
  const store = {
    status: null as SyncStatus | null,
    running: false,
    error: null as string | null,
    /** The account this state belongs to; another account resets it. */
    accountId: null as string | null,
    /** Auto-sync tries once per account and last-sync time, so a failing run is not restarted in a loop. */
    autoKey: null as string | null,
    listeners: new Set<() => void>(),
    completions: new Set<() => void>(),
    emit() {
      this.listeners.forEach((l) => l());
    },
  };

  function bindTo(accountId: string) {
    if (store.accountId === accountId) return;
    store.accountId = accountId;
    store.status = null;
    store.error = null;
    store.emit();
  }

  async function step(action: "start" | "continue"): Promise<SyncResponse> {
    // Our own per-minute limit: wait it out instead of failing a long first sync.
    for (let i = 0; ; i++) {
      try {
        return await post<SyncResponse>(path, { action });
      } catch (e) {
        if (i < 5 && e instanceof ApiError && e.status === 429) {
          const after = typeof e.body.retryAfter === "number" ? e.body.retryAfter : 10;
          await sleep(Math.min(Math.max(after, 1), 60) * 1000);
          continue;
        }
        throw e;
      }
    }
  }

  /** Drive a sync to completion, one provider page per request. */
  async function run(start: boolean): Promise<void> {
    if (store.running) return;
    store.running = true;
    store.error = null;
    store.emit();
    try {
      let status = await step(start ? "start" : "continue");
      store.status = status;
      store.emit();
      for (let i = 0; i < 5000 && !status.done && status.connected !== false; i++) {
        if (status.run?.phase === "failed") break;
        const wait = status.run?.retry_at ? Math.max(0, Date.parse(status.run.retry_at) - Date.now()) : 0;
        // Longer than a page stays open: say why. The run goes on the next time SwipeSort is opened.
        if (wait > 3600_000) {
          store.error = status.run?.error ?? "Sync failed";
          break;
        }
        if (wait) await sleep(Math.min(wait + 100, 120_000));
        status = await step("continue");
        store.status = status;
        store.emit();
      }
      if (status.done && status.run?.phase === "done") {
        await loadMe(true);
        void reloadShelves();
        reloadLoadedMedia(source);
        store.completions.forEach((fn) => fn());
      }
      if (status.run?.phase === "failed") store.error = status.run.error === "reconnect" ? "reconnect" : status.run.error ?? "Sync failed";
    } catch (e) {
      store.error =
        e instanceof ApiError && (e.code === `${source}_reconnect` || e.code === "reconnect") ? "reconnect" : e instanceof OfflineError ? "Offline" : e instanceof Error ? e.message : "Sync failed";
      void loadMe(true);
    } finally {
      store.running = false;
      store.emit();
    }
  }

  return {
    run,
    /** The sync's state, for code outside React. */
    getState: () => ({ status: store.status, running: store.running, error: store.error }),
    /** Called whenever the state changes. Returns an unsubscribe. */
    subscribe(fn: () => void): () => void {
      store.listeners.add(fn);
      return () => void store.listeners.delete(fn);
    },
    /** Called after each complete sync. Returns an unsubscribe. */
    onSynced(fn: () => void): () => void {
      store.completions.add(fn);
      return () => void store.completions.delete(fn);
    },
    /** Sync on first connect, when stale (24h), or to resume an interrupted run; only when linked and healthy. */
    auto(me: Me | null): void {
      if (!me) return;
      bindTo(me.account.id);
      const connection = me.connections?.[source];
      if (connection?.state !== "connected" || store.running) return;
      const last = connection.lastSyncedAt ? Date.parse(connection.lastSyncedAt) : 0;
      const key = `${me.account.id}:${connection.lastSyncedAt ?? ""}`;
      if (store.autoKey === key) return;
      store.autoKey = key;
      if (!last || Date.now() - last > 24 * 3600 * 1000) void run(true);
      else
        void get<SyncResponse>(path)
          .then((s) => {
            store.status = s;
            store.emit();
            if (!s.done && s.connected !== false) void run(false);
          })
          .catch(() => undefined);
    },
  };
}
