// Visible words for what a pile compares. Every UI string that names the items being ranked goes
// through here, so a movie pile never talks about books and a book pile reads exactly as before.

import { useMemo } from "react";
import { mediaCopy, type MediaCopy, type MediaSource } from "@/domain/media";
import { collectionOf, collectionUnits, sourceSpec, unitSpec } from "@/domain/registry";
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
  /** "Times watched", "First played", "Last read". */
  times: string;
  first: string;
  last: string;
  /** What an item belongs to: "Show", "Artist"; the unit itself when nothing. */
  Parent: string;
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
    times: `Times ${c.finished}`,
    first: `First ${c.finished}`,
    last: `Last ${c.finished}`,
    Parent: cap(mediaCopy(unitSpec(u).parent ?? u).singular),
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

/** A pile's quiet type label: "Books", "Movies", "TV · Seasons", "Imported list". */
export function typeLabel(unit: Unit | null | undefined): string {
  const c = copyForUnit(unit);
  return collectionUnits(collectionOf(c.unit)).length > 1 ? `${c.type} · ${c.label}` : c.type;
}

/** What to say of an item its service no longer has ("No longer on Trakt"); null for a file's rows. */
export const goneFrom = (source: MediaSource) => (source === "import" ? null : `No longer on ${sourceSpec(source).label}`);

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
