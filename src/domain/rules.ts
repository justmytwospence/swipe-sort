// Shelf membership rules: recursive All/Any/Not groups over library fields, plus manual adjustments.

import type { Book, Clause, RuleGroup, ShelfConfig, Unit } from "./types";
import { MAX_RULE_CLAUSES, MAX_RULE_DEPTH } from "./types";
import { hasWatchStatus, mediaCopy, unitOf, watchStatusesFor, type MediaItem } from "./media";

const lc = (s: string) => s.trim().toLowerCase();

type Field = Clause["field"];

const BOOK_FIELDS: readonly Field[] = ["form", "classification", "genre", "tag", "label", "author", "series", "list", "status", "seriesShape", "pages", "releaseYear", "readCount", "rating", "lastRead", "dateAdded"];
const SCREEN_FIELDS: readonly Field[] = ["genre", "releaseYear", "rating", "playCount", "firstWatched", "lastWatched", "watchStatus"];

/** Rule fields that exist for a unit. Imported items carry no filterable facts. */
export function fieldsFor(unit: Unit): readonly Field[] {
  switch (unit) {
    case "book":
      return BOOK_FIELDS;
    case "movie":
      return SCREEN_FIELDS;
    case "show":
      return [...SCREEN_FIELDS, "showId"];
    case "season":
    case "episode":
      return [...SCREEN_FIELDS, "showId", "seasonNumber"];
    case "item":
      return [];
  }
}

/** Depth and size limits, plus (for `unit`) that every clause is a field and value that unit has. */
export function validateRule(rule: RuleGroup, unit: Unit = "book"): string | null {
  let clauses = 0;
  const allowed = new Set(fieldsFor(unit));
  const statuses = new Set(watchStatusesFor(unit));
  const walk = (g: RuleGroup, depth: number): string | null => {
    if (depth > MAX_RULE_DEPTH) return `Rules can be nested at most ${MAX_RULE_DEPTH} levels deep.`;
    for (const c of g.children) {
      if ("kind" in c) {
        const e = walk(c, depth + 1);
        if (e) return e;
        continue;
      }
      if (++clauses > MAX_RULE_CLAUSES) return `A pile can have at most ${MAX_RULE_CLAUSES} conditions.`;
      if (!allowed.has(c.field)) return `That condition isn't available for ${mediaCopy(unit).plural}.`;
      if (c.field === "watchStatus" && c.values.some((v) => !statuses.has(v))) return `That watch status isn't available for ${mediaCopy(unit).plural}.`;
    }
    return null;
  };
  return walk(rule, 1);
}

/**
 * Unit-level checks for a whole config: the rule, the import link, and (outside books) no series or
 * custom grouping. Member ids are checked against the owner's library on the server.
 */
export function validateConfig(config: ShelfConfig): string | null {
  const unit = unitOf(config);
  if (unit === "item" && !config.importId) return "An imported pile needs its import.";
  if (unit !== "item" && config.importId) return "Only imported piles refer to an import.";
  if (unit !== "book") {
    const g = config.grouping;
    if (g.series !== "individual" || Object.keys(g.seriesOverrides).length || Object.keys(g.seriesChoice).length || g.custom.length)
      return `Grouping isn't available for ${mediaCopy(unit).plural}.`;
  }
  return validateRule(config.rule, unit);
}

function inRange(v: number | null, min?: number | null, max?: number | null): boolean {
  if (v == null) return false;
  if (min != null && v < min) return false;
  if (max != null && v > max) return false;
  return true;
}

function setMatch(have: string[], want: string[], op: "any" | "all" | "none"): boolean {
  const h = new Set(have.map(lc));
  const w = want.map(lc);
  if (op === "any") return w.some((x) => h.has(x));
  if (op === "all") return w.every((x) => h.has(x));
  return !w.some((x) => h.has(x));
}

export function matchesClause(book: Book, c: Clause): boolean {
  switch (c.field) {
    case "form":
      return c.values.includes(book.form);
    case "classification":
      return c.values.includes(book.classification);
    case "genre":
      return setMatch(book.genres, c.values, c.op as "any" | "all" | "none");
    case "tag":
      return setMatch(book.tags, c.values, c.op as "any" | "all" | "none");
    case "label":
      return setMatch(book.labels, c.values, c.op as "any" | "all" | "none");
    case "author":
      return setMatch(book.authors, c.values, c.op as "any" | "all" | "none");
    case "series": {
      const hit = book.series.some((s) => (c.values as number[]).includes(s.id));
      return c.op === "in" ? hit : !hit;
    }
    case "list": {
      const hit = book.lists.some((l) => (c.values as number[]).includes(l));
      return c.op === "in" ? hit : !hit;
    }
    case "status": {
      const hit = (c.values as number[]).includes(book.status);
      return c.op === "in" ? hit : !hit;
    }
    case "seriesShape":
      return c.op === "standalone" ? book.series.length === 0 : book.series.length > 0;
    case "pages":
    case "releaseYear":
    case "readCount":
    case "rating": {
      const v = c.field === "pages" ? book.pages : c.field === "releaseYear" ? book.releaseYear : c.field === "readCount" ? book.readCount : book.rating;
      if (c.op === "unknown") return v == null;
      return inRange(v, (c as { min?: number | null }).min, (c as { max?: number | null }).max);
    }
    case "lastRead":
    case "dateAdded": {
      const v = c.field === "lastRead" ? book.lastRead : book.dateAdded;
      if (c.op === "unknown") return v == null;
      if (v == null) return false;
      const { from, to } = c as { from?: string | null; to?: string | null };
      if (from && v < from) return false;
      if (to && v > to) return false;
      return true;
    }
    default:
      // Screen-media fields (watch status, shows, seasons, plays) never match a book.
      return false;
  }
}

function dateIn(v: string | null, c: { op: string; from?: string | null; to?: string | null }): boolean {
  if (c.op === "unknown") return v == null;
  if (v == null) return false;
  const day = v.slice(0, 10);
  if (c.from && day < c.from) return false;
  if (c.to && day > c.to) return false;
  return true;
}

/** One clause against a movie, show, season, episode or imported item. Book-only fields never match. */
export function matchesMediaClause(item: MediaItem, c: Clause): boolean {
  switch (c.field) {
    case "genre":
      return setMatch(item.genres, c.values, c.op as "any" | "all" | "none");
    case "watchStatus":
      return c.op === "any" ? c.values.some((s) => hasWatchStatus(item, s)) : !c.values.some((s) => hasWatchStatus(item, s));
    case "showId": {
      const hit = item.show != null && (c.values as number[]).includes(item.show.id);
      return c.op === "in" ? hit : !hit;
    }
    case "releaseYear":
    case "rating":
    case "playCount":
    case "seasonNumber": {
      const v = c.field === "releaseYear" ? item.releaseYear : c.field === "rating" ? item.rating : c.field === "playCount" ? item.plays : item.seasonNumber;
      if (c.op === "unknown") return v == null;
      return inRange(v, (c as { min?: number | null }).min, (c as { max?: number | null }).max);
    }
    case "firstWatched":
    case "lastWatched":
      return dateIn(c.field === "firstWatched" ? item.firstWatched : item.lastWatched, c as { op: string; from?: string | null; to?: string | null });
    default:
      return false;
  }
}

export function matchesMedia(item: MediaItem, g: RuleGroup): boolean {
  const results = g.children.map((c) => ("kind" in c ? matchesMedia(item, c) : matchesMediaClause(item, c)));
  if (g.mode === "all") return results.every(Boolean);
  if (g.mode === "any") return results.length === 0 || results.some(Boolean);
  return !results.some(Boolean);
}

export function matches(book: Book, g: RuleGroup): boolean {
  const results = g.children.map((c) => ("kind" in c ? matches(book, c) : matchesClause(book, c)));
  if (g.mode === "all") return results.every(Boolean);
  if (g.mode === "any") return results.length === 0 || results.some(Boolean);
  // not: none of the children match
  return !results.some(Boolean);
}

export type Membership<T = Book> = {
  /** Member books (or media items), available for comparison. */
  members: T[];
  /** Frozen members (or manual includes) that are no longer in the reader's library. */
  unavailable: number[];
  /** Matching books the reader manually omitted. */
  omitted: number[];
};

export function resolve(config: ShelfConfig, books: Book[]): Membership {
  return resolveWith(config, books, (b) => matches(b, config.rule));
}

/**
 * Membership of a non-book pile. Items of another unit, or (for imported piles) another import, are
 * filtered out first: to rules, includes, omissions and frozen ids they are simply not in the library.
 */
export function resolveMedia(config: ShelfConfig, items: MediaItem[]): Membership<MediaItem> {
  const unit = unitOf(config);
  const scoped = items.filter((i) => i.unit === unit && (unit !== "item" || i.importId === config.importId));
  return resolveWith(config, scoped, (i) => matchesMedia(i, config.rule));
}

function resolveWith<T extends { id: number; removed: boolean }>(config: ShelfConfig, books: T[], matchRule: (b: T) => boolean): Membership<T> {
  const byId = new Map(books.map((b) => [b.id, b]));
  const omit = new Set(config.omit);
  const include = new Set(config.include.filter((id) => !omit.has(id)));
  const chosen = new Set<number>();
  const unavailable = new Set<number>();
  const omitted: number[] = [];
  const consider = (id: number, viaRule: boolean) => {
    const b = byId.get(id);
    if (!b || b.removed) {
      unavailable.add(id);
      return;
    }
    if (omit.has(id)) {
      if (viaRule) omitted.push(id);
      return;
    }
    chosen.add(id);
  };
  if (config.membership.mode === "frozen") for (const id of config.membership.bookIds) consider(id, true);
  else for (const b of books) if (!b.removed && matchRule(b)) consider(b.id, true);
  for (const id of include) consider(id, false);
  const members = books.filter((b) => chosen.has(b.id));
  return { members, unavailable: [...unavailable], omitted };
}
