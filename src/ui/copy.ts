// Visible words for what a pile compares. Every UI string that names the items being ranked goes
// through here, so a movie pile never talks about books and a book pile reads exactly as before.

import { useMemo } from "react";
import { mediaCopy, type MediaCopy } from "@/domain/media";
import type { Entity, Unit, WatchStatus } from "@/domain/types";

export type UiCopy = MediaCopy & {
  unit: Unit;
  /** True for book piles: Hardcover links, series grouping, sharing and book-only rules apply. */
  isBook: boolean;
  /** Capitalized singular: "Book", "Movie", "Item". */
  One: string;
  /** Capitalized plural: "Books", "Movies", "Items". */
  Many: string;
  /** "a book", "an item". */
  aOne: string;
  /** "1 book", "3 books". */
  count: (n: number) => string;
  /** "book" or "books" for a count. */
  noun: (n: number) => string;
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const cache = new Map<Unit, UiCopy>();

export function copyForUnit(unit: Unit | null | undefined): UiCopy {
  const u: Unit = unit ?? "book";
  const hit = cache.get(u);
  if (hit) return hit;
  const c = mediaCopy(u);
  const out: UiCopy = {
    ...c,
    unit: u,
    isBook: u === "book",
    One: cap(c.singular),
    Many: cap(c.plural),
    aOne: `${/^[aeiou]/.test(c.singular) ? "an" : "a"} ${c.singular}`,
    noun: (n) => (n === 1 ? c.singular : c.plural),
    count: (n) => `${n.toLocaleString()} ${n === 1 ? c.singular : c.plural}`,
  };
  cache.set(u, out);
  return out;
}

/** Copy for a loaded pile payload; a payload without a unit (or none yet) is a book pile. */
export function copyFor(payload: { unit?: Unit | null } | null | undefined): UiCopy {
  return copyForUnit(payload?.unit ?? "book");
}

/** Copy for the pile a snapshot shows. */
export function useCopy(snap: { payload: { unit?: Unit | null } | null } | null | undefined): UiCopy {
  const unit = snap?.payload?.unit ?? "book";
  return useMemo(() => copyForUnit(unit), [unit]);
}

/** Series and custom groups hold several members; books and single items (movies, rows) never do. */
export const isGroup = (e: Pick<Entity, "kind">) => e.kind === "series" || e.kind === "custom";

/** Labels for observed watch facts. */
export const WATCH_STATUS_LABEL: Record<WatchStatus, string> = {
  watched: "Watched",
  unwatched: "Unwatched",
  inProgress: "In progress",
  caughtUp: "Caught up",
  watchlist: "On watchlist",
  rated: "Rated",
};
