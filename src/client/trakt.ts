"use client";
// Resumable Trakt sync driver: one provider page per request, honouring retry times, with its own
// status and error so a Trakt problem never blocks Hardcover (or the other way round).

import { useCallback, useEffect, useState } from "react";
import { ApiError, get, OfflineError, post } from "./api";
import { loadMe, reloadLoadedScreenMedia, type Me, type SyncStatus } from "./library";
import { reloadShelves } from "./shelves";

type TraktSyncResponse = SyncStatus & { connected?: false };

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

/** Called after each complete Trakt sync, so movie and TV views can refetch. Returns an unsubscribe. */
export function onTraktSynced(fn: () => void): () => void {
  store.completions.add(fn);
  return () => void store.completions.delete(fn);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function step(action: "start" | "continue"): Promise<TraktSyncResponse> {
  // Our own per-minute limit: wait it out instead of failing a long first sync.
  for (let i = 0; ; i++) {
    try {
      return await post<TraktSyncResponse>("/api/sync/trakt", { action });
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

/** Drive a Trakt sync to completion, one provider page per request. */
export async function runTraktSync(start: boolean): Promise<void> {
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
      if (wait) await sleep(Math.min(wait + 100, 120_000));
      status = await step("continue");
      store.status = status;
      store.emit();
    }
    if (status.done && status.run?.phase === "done") {
      await loadMe(true);
      void reloadShelves();
      reloadLoadedScreenMedia();
      store.completions.forEach((fn) => fn());
    }
    if (status.run?.phase === "failed") store.error = status.run.error === "reconnect" ? "reconnect" : status.run.error ?? "Sync failed";
  } catch (e) {
    store.error =
      e instanceof ApiError && (e.code === "trakt_reconnect" || e.code === "reconnect") ? "reconnect" : e instanceof OfflineError ? "Offline" : e instanceof Error ? e.message : "Sync failed";
    void loadMe(true);
  } finally {
    store.running = false;
    store.emit();
  }
}

/** The Trakt sync's state, for code outside React. */
export const traktSyncState = () => ({ status: store.status, running: store.running, error: store.error });

/** Called whenever the Trakt sync's state changes. Returns an unsubscribe. */
export function onTraktSyncChange(fn: () => void): () => void {
  store.listeners.add(fn);
  return () => void store.listeners.delete(fn);
}

export function useTraktSync() {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    store.listeners.add(l);
    return () => void store.listeners.delete(l);
  }, []);
  const start = useCallback(() => runTraktSync(true), []);
  const resume = useCallback(() => runTraktSync(false), []);
  return { status: store.status, running: store.running, error: store.error, start, resume };
}

/** Sync Trakt on first connect, when stale (24h), or resume an interrupted run; only when linked and healthy. */
export function traktAutoSync(me: Me | null): void {
  if (!me) return;
  bindTo(me.account.id);
  const trakt = me.connections?.trakt;
  if (trakt?.state !== "connected" || store.running) return;
  const last = trakt.lastSyncedAt ? Date.parse(trakt.lastSyncedAt) : 0;
  const key = `${me.account.id}:${trakt.lastSyncedAt ?? ""}`;
  if (store.autoKey === key) return;
  store.autoKey = key;
  if (!last || Date.now() - last > 24 * 3600 * 1000) void runTraktSync(true);
  else
    void get<TraktSyncResponse>("/api/sync/trakt")
      .then((s) => {
        store.status = s;
        store.emit();
        if (!s.done && s.connected !== false) void runTraktSync(false);
      })
      .catch(() => undefined);
}

/** `traktAutoSync` whenever the account changes, for the app shell. */
export function useTraktAutoSync(me: Me | null) {
  useEffect(() => traktAutoSync(me), [me]);
}
