"use client";
// Trakt's sync, driven a page at a time (`sync-driver.ts`).

import { useCallback, useEffect, useState } from "react";
import { syncDriver } from "./sync-driver";

const traktSync = syncDriver("trakt");

export const runTraktSync = traktSync.run;
export const traktAutoSync = traktSync.auto;
/** Called after each complete Trakt sync, so movie and TV views can refetch. Returns an unsubscribe. */
export const onTraktSynced = traktSync.onSynced;
/** The Trakt sync's state, for code outside React. */
export const traktSyncState = traktSync.getState;
/** Called whenever the Trakt sync's state changes. Returns an unsubscribe. */
export const onTraktSyncChange = traktSync.subscribe;

export function useTraktSync() {
  const [, force] = useState(0);
  useEffect(() => traktSync.subscribe(() => force((n) => n + 1)), []);
  const start = useCallback(() => traktSync.run(true), []);
  const resume = useCallback(() => traktSync.run(false), []);
  return { ...traktSync.getState(), start, resume };
}
