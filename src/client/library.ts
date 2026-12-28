"use client";
// Library cache, account info and the resumable sync driver.

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { Book, ListRef } from "@/domain/types";
import type { MediaItem, MediaUnit } from "@/domain/media";
import type { ConnectionId, ProviderId } from "@/domain/registry";
import { ApiError, get, OfflineError, post } from "./api";
import { bindAccount, boundAccount, migrateLegacyPending } from "./pending";
import { resetShelves } from "./shelves";
import { setIdentityLoader, setStoreAccount } from "./store";

export type { ConnectionId, ProviderId };
/** connected: grant works; reconnect: grant lost; disconnected: unlinked by the owner, identity kept; none: never linked. */
export type ConnectionState = "connected" | "reconnect" | "disconnected" | "none";
export type Connection = { available: boolean; state: ConnectionState; connected: boolean; username: string | null; lastSyncedAt: string | null };
export type PasskeyInfo = { id: string; createdAt: string; lastUsedAt: string | null };
export type Handedness = "left" | "right";
export const handednessOf = (me: Me | null | undefined): Handedness => (me?.account.handedness === "left" ? "left" : "right");
export type Me = {
  account: {
    /** Stable account id: binds caches and queued work. */
    id: string;
    /** Internal account username, unchanged by display name preferences. */
    username: string;
    /** Optional private display name override. */
    displayName?: string | null;
    /** Which hand holds the phone: the close button in Compare and Quick Tier sits on that side. Absent in old caches: right. */
    handedness?: Handedness;
    /** The Hardcover grant was lost (only when Hardcover is linked). */
    grantLost: boolean;
    /** Last Hardcover sync. */
    lastSyncedAt: string | null;
    libraryRevision: number;
    /** Signed in within the last 10 minutes: may change sign-in methods. */
    recentAuth: boolean;
  };
  /** Services that aren't sign-in methods may be missing: an older server or cache doesn't know them. */
  connections: Record<ProviderId, Connection> & Partial<Record<ConnectionId, Connection>>;
  passkeys: PasskeyInfo[];
  publishing: boolean;
};
export type SyncStatus = { run: { id: string; phase: string; fetched: number; retry_at: string | null; error: string | null } | null; done: boolean; lastSyncedAt: string | null };

type LibState = { books: (Book & { revision: number })[]; lists: ListRef[]; revision: number; lastSyncedAt: string | null; loaded: boolean; error: string | null };

const lib = {
  state: { books: [], lists: [], revision: -1, lastSyncedAt: null, loaded: false, error: null } as LibState,
  listeners: new Set<() => void>(),
  loading: null as Promise<void> | null,
  /** Bumped on reset so a response for the previous account is discarded. */
  generation: 0,
  set(patch: Partial<LibState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  },
};

/** Forget the cached library (another account signed in on this tab). */
function resetLibrary() {
  lib.loading = null;
  lib.generation++;
  lib.set({ books: [], lists: [], revision: -1, lastSyncedAt: null, loaded: false, error: null });
  resetMedia();
}

export function reloadLibrary(): Promise<void> {
  if (lib.loading) return lib.loading;
  const gen = lib.generation;
  lib.loading = (async () => {
    try {
      const books: LibState["books"] = [];
      let offset: number | null = 0;
      let lists: ListRef[] = lib.state.lists;
      let revision = 0;
      let lastSyncedAt: string | null = null;
      while (offset != null) {
        const page: { books: LibState["books"]; next: number | null; lists?: ListRef[]; revision: number; lastSyncedAt: string | null } = await get(`/api/library?offset=${offset}&limit=1000`);
        books.push(...page.books);
        if (page.lists) lists = page.lists;
        revision = page.revision;
        lastSyncedAt = page.lastSyncedAt;
        offset = page.next;
      }
      if (gen === lib.generation) lib.set({ books, lists, revision, lastSyncedAt, loaded: true, error: null });
    } catch (e) {
      if (gen === lib.generation) lib.set({ error: e instanceof OfflineError ? "Offline" : "Your library couldn't be loaded.", loaded: lib.state.loaded });
    } finally {
      if (gen === lib.generation) lib.loading = null;
    }
  })();
  return lib.loading;
}

export const booksSnapshot = () => lib.state;
export const mediaSnapshot = (unit: MediaUnit, importId?: string | null) => media.states.get(mediaKeyFor(unit, importId)) ?? EMPTY_MEDIA;

export function onLibraryChange(listener: () => void): () => void {
  lib.listeners.add(listener);
  media.listeners.add(listener);
  return () => {
    lib.listeners.delete(listener);
    media.listeners.delete(listener);
  };
}

export function useLibrary() {
  const state = useSyncExternalStore(
    (fn) => {
      lib.listeners.add(fn);
      return () => lib.listeners.delete(fn);
    },
    () => lib.state,
    () => lib.state,
  );
  useEffect(() => {
    if (!lib.state.loaded && !lib.loading) void reloadLibrary();
  }, []);
  return state;
}

// ---------------------------------------------------------------------------
// Movies, TV and imported items: one cache per account, unit and import, loaded page by page.

export type MediaLibState = { items: MediaItem[]; revision: number; loaded: boolean; error: string | null };
const EMPTY_MEDIA: MediaLibState = { items: [], revision: -1, loaded: false, error: null };

const media = {
  states: new Map<string, MediaLibState>(),
  loading: new Map<string, Promise<void>>(),
  listeners: new Set<() => void>(),
  generation: 0,
  emit() {
    this.listeners.forEach((l) => l());
  },
};

function resetMedia() {
  media.generation++;
  media.states.clear();
  media.loading.clear();
  media.emit();
}

/** Cache key: the bound account, the unit and (imported items only) the import. */
export function mediaKeyFor(unit: MediaUnit, importId?: string | null): string {
  return `${meStore.boundId ?? ""}|${unit}|${unit === "item" ? (importId ?? "") : ""}`;
}

/** Refetch movie and TV units that are already loaded (after a Trakt sync). */
export function reloadLoadedScreenMedia(): void {
  const prefix = `${meStore.boundId ?? ""}|`;
  for (const [key, st] of media.states) {
    if (!st.loaded || !key.startsWith(prefix)) continue;
    const unit = key.slice(prefix.length).split("|")[0] as MediaUnit;
    if (unit === "movie" || unit === "show" || unit === "season" || unit === "episode") void reloadMedia(unit);
  }
}

/** Load every page of one unit (or one import's rows) for the signed-in account. */
export function reloadMedia(unit: MediaUnit, importId?: string | null): Promise<void> {
  const key = mediaKeyFor(unit, importId);
  const running = media.loading.get(key);
  if (running) return running;
  const gen = media.generation;
  const current = () => gen === media.generation;
  const job = (async () => {
    try {
      const items: MediaItem[] = [];
      let offset: number | null = 0;
      let revision = 0;
      const scope = `unit=${unit}${unit === "item" && importId ? `&importId=${encodeURIComponent(importId)}` : ""}`;
      while (offset != null) {
        const page: { items: MediaItem[]; next: number | null; revision: number } = await get(`/api/library?${scope}&offset=${offset}&limit=1000`);
        items.push(...page.items);
        revision = page.revision;
        offset = page.next;
      }
      if (current()) media.states.set(key, { items, revision, loaded: true, error: null });
    } catch (e) {
      if (current()) media.states.set(key, { ...(media.states.get(key) ?? EMPTY_MEDIA), error: e instanceof OfflineError ? "Offline" : "Your library couldn't be loaded." });
    } finally {
      if (current()) {
        media.loading.delete(key);
        media.emit();
      }
    }
  })();
  media.loading.set(key, job);
  return job;
}

/**
 * The signed-in account's items of one unit (or one import). Pass `null` for no media (a book pile):
 * nothing loads. Books keep using `useLibrary`.
 */
export function useMediaLibrary(unit: MediaUnit | null, importId?: string | null): MediaLibState {
  const key = unit ? mediaKeyFor(unit, importId) : null;
  const state = useSyncExternalStore(
    (fn) => {
      media.listeners.add(fn);
      return () => media.listeners.delete(fn);
    },
    () => (key ? (media.states.get(key) ?? EMPTY_MEDIA) : EMPTY_MEDIA),
    () => EMPTY_MEDIA,
  );
  useEffect(() => {
    if (!unit || !key) return;
    if (unit === "item" && !importId) return;
    if (!media.states.get(key)?.loaded && !media.loading.has(key)) void reloadMedia(unit, importId);
  }, [unit, importId, key]);
  return state;
}

// ---------------------------------------------------------------------------

const meStore = { me: null as Me | null, listeners: new Set<() => void>(), loading: null as Promise<Me | null> | null, boundId: null as string | null };

/**
 * Bind caches and queued work to the stable account id. Queues from before SwipeSort were keyed by
 * the Hardcover username: move only this owner's verified piles, and only when that username is the
 * signed-in account's own Hardcover identity. Everything else queued on this browser is dropped.
 */
async function bindIdentity(me: Me): Promise<void> {
  const id = me.account.id;
  if (meStore.boundId && meStore.boundId !== id) {
    resetLibrary();
    resetShelves();
    syncStore.status = null;
    syncStore.error = null;
    syncStore.emit();
  }
  meStore.boundId = id;
  const prev = boundAccount();
  const hc = me.connections?.hardcover;
  let bind = true;
  if (prev && prev !== id && hc?.connected && hc.username && prev === hc.username) {
    try {
      const { shelves } = await get<{ shelves: { id: string }[] }>("/api/shelves");
      await migrateLegacyPending(prev, id, shelves.map((s) => s.id));
    } catch {
      bind = false; // try again next time rather than drop work we could not verify
    }
  }
  if (bind) await bindAccount(id);
  setStoreAccount(id);
}

export function loadMe(force = false): Promise<Me | null> {
  if (meStore.loading && !force) return meStore.loading;
  meStore.loading = get<Me>("/api/me")
    .then(async (me) => {
      await bindIdentity(me);
      meStore.me = me;
      meStore.listeners.forEach((l) => l());
      return me;
    })
    .catch(() => null);
  return meStore.loading;
}

// A pile opened before the account is known waits for it instead of queueing anonymously.
setIdentityLoader(() => loadMe());

/** The loaded account, if any. */
export const currentMe = (): Me | null => meStore.me;

/** Called whenever the account loads or is forgotten. Returns an unsubscribe. */
export function onMeChange(fn: () => void): () => void {
  meStore.listeners.add(fn);
  return () => void meStore.listeners.delete(fn);
}

/**
 * Forget the signed-in account in a page that stays open after signing out (the native bridge): the
 * account, its library, its pile list and its sync state. Pages on the web leave for `/` instead.
 */
export function forgetMe(): void {
  meStore.me = null;
  meStore.boundId = null;
  meStore.loading = null;
  resetLibrary();
  resetShelves();
  syncStore.status = null;
  syncStore.error = null;
  syncStore.autoKey = null;
  syncStore.emit();
  meStore.listeners.forEach((l) => l());
}

export function useMe(): Me | null {
  const me = useSyncExternalStore(
    (fn) => {
      meStore.listeners.add(fn);
      return () => meStore.listeners.delete(fn);
    },
    () => meStore.me,
    () => null,
  );
  useEffect(() => {
    if (!meStore.me) void loadMe();
  }, []);
  return me;
}

// ---------------------------------------------------------------------------

const syncStore = {
  status: null as SyncStatus | null,
  running: false,
  error: null as string | null,
  /** The account and last-sync time auto-sync last tried (see `autoSync`). */
  autoKey: null as string | null,
  listeners: new Set<() => void>(),
  emit() {
    this.listeners.forEach((l) => l());
  },
};

/** Drive a sync to completion one provider page per request, honouring retry times. */
export async function runSync(start: boolean): Promise<void> {
  if (syncStore.running) return;
  syncStore.running = true;
  syncStore.error = null;
  syncStore.emit();
  try {
    let status = await post<SyncStatus>("/api/sync", { action: start ? "start" : "continue" });
    syncStore.status = status;
    syncStore.emit();
    for (let i = 0; i < 2000 && !status.done; i++) {
      if (status.run?.phase === "failed") break;
      const wait = status.run?.retry_at ? Math.max(0, Date.parse(status.run.retry_at) - Date.now()) : 0;
      if (wait) await new Promise((r) => setTimeout(r, Math.min(wait + 100, 120_000)));
      status = await post<SyncStatus>("/api/sync", { action: "continue" });
      syncStore.status = status;
      syncStore.emit();
    }
    if (status.done && status.run?.phase === "done") {
      await reloadLibrary();
      await loadMe(true);
    }
    if (status.run?.phase === "failed") syncStore.error = status.run.error ?? "Sync failed";
  } catch (e) {
    syncStore.error = e instanceof ApiError && e.code === "reconnect" ? "reconnect" : e instanceof OfflineError ? "Offline" : e instanceof Error ? e.message : "Sync failed";
    void loadMe(true);
  } finally {
    syncStore.running = false;
    syncStore.emit();
  }
}

/** The Hardcover sync's state, for code outside React. */
export const syncState = () => ({ status: syncStore.status, running: syncStore.running, error: syncStore.error });

/** Called whenever the Hardcover sync's state changes. Returns an unsubscribe. */
export function onSyncChange(fn: () => void): () => void {
  syncStore.listeners.add(fn);
  return () => void syncStore.listeners.delete(fn);
}

export function useSync() {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    syncStore.listeners.add(l);
    return () => void syncStore.listeners.delete(l);
  }, []);
  const start = useCallback(() => runSync(true), []);
  const resume = useCallback(() => runSync(false), []);
  return { status: syncStore.status, running: syncStore.running, error: syncStore.error, start, resume };
}

/** Kick off a Hardcover sync on first sign-in, when stale (24h), or resume an interrupted one; only when linked and healthy. */
export function autoSync(me: Me | null): void {
  if (!me || me.connections?.hardcover?.state !== "connected" || syncStore.running) return;
  const lastSynced = me.connections.hardcover.lastSyncedAt;
  // Once per account and last-sync time: a failed run reloads the account, which must not start it again.
  const key = `${me.account.id}:${lastSynced ?? ""}`;
  if (syncStore.autoKey === key) return;
  syncStore.autoKey = key;
  const last = lastSynced ? Date.parse(lastSynced) : 0;
  if (!last || Date.now() - last > 24 * 3600 * 1000) void runSync(true);
  else
    void get<SyncStatus>("/api/sync")
      .then((s) => {
        syncStore.status = s;
        syncStore.emit();
        if (!s.done) void runSync(false);
      })
      .catch(() => undefined);
}

/** `autoSync` whenever the account changes, for the app shell. */
export function useAutoSync(me: Me | null) {
  useEffect(() => autoSync(me), [me]);
}
