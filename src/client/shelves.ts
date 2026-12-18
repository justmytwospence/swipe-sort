"use client";
import { useEffect, useSyncExternalStore } from "react";
import type { ShelfSummary } from "@/server/shelves";
import { get } from "./api";

const s = {
  shelves: null as ShelfSummary[] | null,
  error: null as string | null,
  listeners: new Set<() => void>(),
  loading: null as Promise<void> | null,
  /** Bumped on reset so a response for the previous account is discarded. */
  generation: 0,
};

/** Drop the cached pile list (account switch or sign-out); the next reader reloads their own. */
export function resetShelves() {
  s.generation++;
  s.shelves = null;
  s.error = null;
  s.loading = null;
  s.listeners.forEach((l) => l());
}

export function reloadShelves(): Promise<void> {
  if (s.loading) return s.loading;
  const gen = s.generation;
  const current = () => gen === s.generation;
  s.loading = get<{ shelves: ShelfSummary[] }>("/api/shelves")
    .then((r) => {
      if (!current()) return;
      s.shelves = r.shelves;
      s.error = null;
    })
    .catch(() => {
      if (current()) s.error = "Your piles couldn't be loaded.";
    })
    .finally(() => {
      if (!current()) return;
      s.loading = null;
      s.listeners.forEach((l) => l());
    });
  return s.loading;
}

/** Reload from the server now: a load already in flight may predate a change, so wait for it and load again. */
export async function freshShelves(): Promise<void> {
  if (s.loading) await s.loading;
  return reloadShelves();
}

/** The loaded pile list (null until it loads) and its error, for code outside React. */
export const shelvesState = () => ({ shelves: s.shelves, error: s.error });

/** Called whenever the pile list reloads or resets. Returns an unsubscribe. */
export function onShelvesChange(fn: () => void): () => void {
  s.listeners.add(fn);
  return () => void s.listeners.delete(fn);
}

export function useShelves() {
  const shelves = useSyncExternalStore(
    (fn) => {
      s.listeners.add(fn);
      return () => s.listeners.delete(fn);
    },
    () => s.shelves,
    () => null,
  );
  useEffect(() => {
    if (!s.shelves && !s.loading) void reloadShelves();
  }, []);
  return { shelves, error: s.error, reload: reloadShelves };
}

export type { ShelfSummary };
