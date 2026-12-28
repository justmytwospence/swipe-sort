"use client";
// What the client does for each source in the registry: drive its sync, start its sign-in.

import { useEffect, useState } from "react";
import type { ProviderId, SourceId } from "@/domain/registry";
import { autoSync, onSyncChange, runSync, syncState, type Me, type SyncStatus } from "./library";
import { onTraktSyncChange, runTraktSync, traktAutoSync, traktSyncState } from "./trakt";

export type SyncState = { status: SyncStatus | null; running: boolean; error: string | null };
export type SourceSync = {
  /** Called whenever the state changes. Returns an unsubscribe. */
  subscribe: (fn: () => void) => () => void;
  getState: () => SyncState;
  /** Start a sync, or resume an interrupted one (`start` false), and see it through. */
  run: (start: boolean) => Promise<void>;
  /** Sync on first connect, when stale, or to resume; does nothing otherwise. */
  auto: (me: Me | null) => void;
};
export type ClientSource = { sync?: SourceSync; signInPath?: string };

export const clientSources: Record<ProviderId, ClientSource & { signInPath: string }> & Partial<Record<SourceId, ClientSource>> = {
  hardcover: {
    signInPath: "/api/auth/start",
    sync: { subscribe: (fn) => onSyncChange(fn), getState: () => syncState(), run: (start) => runSync(start), auto: (me) => autoSync(me) },
  },
  trakt: {
    signInPath: "/api/auth/trakt/start",
    sync: { subscribe: (fn) => onTraktSyncChange(fn), getState: () => traktSyncState(), run: (start) => runTraktSync(start), auto: (me) => traktAutoSync(me) },
  },
};

export const syncedSources = () => (Object.entries(clientSources) as [SourceId, ClientSource][]).flatMap(([id, s]) => (s.sync ? [{ id, sync: s.sync }] : []));

export type SyncDriver = SyncState & { start: () => Promise<void>; resume: () => Promise<void> };

/** Every source's sync, live. */
export function useSyncs(): Partial<Record<SourceId, SyncDriver>> {
  const [, force] = useState(0);
  useEffect(() => {
    const offs = syncedSources().map(({ sync }) => sync.subscribe(() => force((n) => n + 1)));
    return () => offs.forEach((off) => off());
  }, []);
  return Object.fromEntries(syncedSources().map(({ id, sync }) => [id, { ...sync.getState(), start: () => sync.run(true), resume: () => sync.run(false) }]));
}

export const autoSyncAll = (me: Me | null) => syncedSources().forEach(({ sync }) => sync.auto(me));

/** `autoSyncAll` whenever the account changes, for the app shell. */
export function useAutoSyncs(me: Me | null) {
  useEffect(() => autoSyncAll(me), [me]);
}
