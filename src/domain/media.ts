// Movies, TV and imported list items: the non-book side of the one typed pile pipeline.
// Books keep their Hardcover shape (`Book`); everything else is a `MediaItem` with a local numeric id.

import { z } from "zod";
import { DEFAULT_QUESTION, UNITS, WATCH_STATUSES, type Book, type CoverImage, type ShelfConfig, type Unit, type WatchStatus } from "./types";

export { UNITS, WATCH_STATUSES };
export type { Unit, WatchStatus };

export const MEDIA_UNITS = ["movie", "show", "season", "episode", "item"] as const;
export type MediaUnit = (typeof MEDIA_UNITS)[number];
export const TV_UNITS = ["show", "season", "episode"] as const;
export type TvUnit = (typeof TV_UNITS)[number];
/** Units that come from a provider (Trakt) rather than a file. */
export type ScreenUnit = Exclude<MediaUnit, "item">;

export type MediaSource = "trakt" | "import";

/** The unit a pile compares. Piles saved before SwipeSort have no unit and are books. */
export function unitOf(config: Pick<ShelfConfig, "unit"> | { unit?: Unit | null } | null | undefined): Unit {
  return config?.unit ?? "book";
}

export const isMediaUnit = (u: Unit): u is MediaUnit => u !== "book";
export const isTvUnit = (u: Unit): u is TvUnit => u === "show" || u === "season" || u === "episode";
export const isScreenUnit = (u: Unit): u is ScreenUnit => u === "movie" || isTvUnit(u);

// ---------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------

export type MediaCopy = {
  /** "book", "movie", "show", "season", "episode", "item". */
  singular: string;
  plural: string;
  /** Past participle for having finished one: read, watched, seen. */
  finished: string;
  /** Default comparison question for a new pile of this unit. */
  question: string;
  /** Visible pile type; the three TV units share "TV". */
  type: "Books" | "Movies" | "TV" | "Imported list";
  /** Capitalized plural for pickers and headings ("Books", "Movies", "Shows", "Seasons", "Episodes", "Items"). */
  label: string;
};

const COPY: Record<Unit, MediaCopy> = {
  book: { singular: "book", plural: "books", finished: "read", question: DEFAULT_QUESTION, type: "Books", label: "Books" },
  movie: { singular: "movie", plural: "movies", finished: "watched", question: "Which movie did you like more?", type: "Movies", label: "Movies" },
  show: { singular: "show", plural: "shows", finished: "watched", question: "Which show did you like more?", type: "TV", label: "Shows" },
  season: { singular: "season", plural: "seasons", finished: "watched", question: "Which season did you like more?", type: "TV", label: "Seasons" },
  episode: { singular: "episode", plural: "episodes", finished: "watched", question: "Which episode did you like more?", type: "TV", label: "Episodes" },
  item: { singular: "item", plural: "items", finished: "seen", question: "Which do you prefer?", type: "Imported list", label: "Items" },
};

export function mediaCopy(unit: Unit | null | undefined): MediaCopy {
  return COPY[unit ?? "book"] ?? COPY.book;
}

/** "1 movie", "3 movies". */
export const countOf = (unit: Unit, n: number) => `${n} ${n === 1 ? mediaCopy(unit).singular : mediaCopy(unit).plural}`;

// ---------------------------------------------------------------------------
// Stored media data
// ---------------------------------------------------------------------------

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}/).max(40);
const Cover = z.object({ url: z.string().min(1).max(2048), color: z.string().max(40).nullable(), width: z.number().nullable(), height: z.number().nullable() }).strict();

/**
 * The jsonb `media_items.data` of one row. Identity (id, owner, source, unit, external key) and removal
 * are columns. Missing provider facts are null, never zero: an unknown count is not "none".
 */
export const MediaData = z
  .object({
    title: z.string().trim().min(1).max(500),
    /** Secondary display lines (e.g. year and director, or a file's subtitle column). */
    subtitle: z.array(z.string().max(500)).max(4).default([]),
    /** Browser-safe image: a file's own HTTPS URL. Provider art uses `artwork` instead. */
    image: Cover.nullable().default(null),
    /** Server-only provider artwork source; the browser only ever sees `/api/artwork/:id`. */
    artwork: z.string().max(2048).nullable().default(null),
    releaseYear: z.number().int().min(0).max(3000).nullable().default(null),
    genres: z.array(z.string().max(120)).max(50).default([]),
    /** Personal rating on the source's own scale (Trakt 1–10); null when not rated. */
    rating: z.number().min(0).max(100).nullable().default(null),
    ratingMax: z.number().positive().max(100).default(10),
    ratedAt: Day.nullable().default(null),
    /** Recorded plays; for shows and seasons, plays of any of their episodes (specials included). */
    plays: z.number().int().min(0).default(0),
    firstWatched: Day.nullable().default(null),
    lastWatched: Day.nullable().default(null),
    watchlisted: z.boolean().default(false),
    watchlistedAt: Day.nullable().default(null),
    /** Shows and seasons: aired regular (non-special) episodes, when known. */
    airedRegular: z.number().int().min(0).nullable().default(null),
    /** Shows and seasons: distinct aired regular episodes with at least one play, when known. */
    watchedRegular: z.number().int().min(0).nullable().default(null),
    /** Parent show (provider show id and title). A show refers to itself. */
    show: z.object({ id: z.number().int(), name: z.string().max(500) }).strict().nullable().default(null),
    /** Seasons and episodes; 0 is the specials season. */
    seasonNumber: z.number().int().min(0).max(10000).nullable().default(null),
    episodeNumber: z.number().int().min(0).max(100000).nullable().default(null),
  })
  .strict();
export type MediaData = z.infer<typeof MediaData>;
/** What a provider normalizer hands to `promoteMedia`; defaults fill the rest. */
export type MediaDataInput = z.input<typeof MediaData>;

/** One movie, show, season, episode or imported row in an owner's library. */
export type MediaItem = Omit<MediaData, "artwork"> & {
  /** Local `media_items.id`; the member id of `m:<id>` keys. Independent of book ids. */
  id: number;
  unit: MediaUnit;
  source: MediaSource;
  /** File import this row came from (source `import` only). */
  importId: string | null;
  removed: boolean;
};

export type LibraryItem = Book | MediaItem;

export const isMedia = (x: LibraryItem): x is MediaItem => "unit" in x && typeof (x as MediaItem).unit === "string";
export const isBook = (x: LibraryItem): x is Book => !isMedia(x);

export const mediaKey = (id: number) => `m:${id}`;
export const MEDIA_KEY = /^m:(\d+)$/;
export function mediaIdOf(key: string): number | null {
  const m = MEDIA_KEY.exec(key);
  return m ? Number(m[1]) : null;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Display title: "Show · Season 2", "Show · Specials", "Show · S01E02 · Title"; otherwise the title. */
export function mediaTitle(item: Pick<MediaItem, "unit" | "title" | "show" | "seasonNumber" | "episodeNumber">): string {
  const show = item.show?.name;
  if (item.unit === "season" && show) return `${show} · ${item.seasonNumber === 0 ? "Specials" : item.seasonNumber != null ? `Season ${item.seasonNumber}` : item.title}`;
  if (item.unit === "episode" && show) {
    const code = item.seasonNumber != null && item.episodeNumber != null ? `S${pad(item.seasonNumber)}E${pad(item.episodeNumber)}` : null;
    return [show, code, item.title].filter(Boolean).join(" · ");
  }
  return item.title;
}

/** True for the specials season and its episodes: identifiable, never part of regular completion. */
export const isSpecial = (item: Pick<MediaItem, "unit" | "seasonNumber">) => (item.unit === "season" || item.unit === "episode") && item.seasonNumber === 0;

/** Rating on a 0–5 scale, for the weak "start from my ratings" seed (Trakt 1–10 becomes /2). */
export function normalizedRating(item: LibraryItem): number | null {
  if (!isMedia(item)) return item.rating;
  if (item.rating == null || item.rating <= 0) return null;
  return (item.rating / item.ratingMax) * 5;
}

// ---------------------------------------------------------------------------
// Watch status
// ---------------------------------------------------------------------------

/** Statuses a rule may ask for, per unit. Progress needs an episode denominator (shows and seasons only). */
export function watchStatusesFor(unit: Unit): readonly WatchStatus[] {
  if (unit === "show" || unit === "season") return WATCH_STATUSES;
  if (unit === "movie" || unit === "episode") return ["watched", "unwatched", "watchlist", "rated"];
  return [];
}

export function hasWatchStatus(item: MediaItem, status: WatchStatus): boolean {
  switch (status) {
    case "watched":
      return item.plays >= 1;
    case "unwatched":
      return item.plays === 0;
    case "inProgress": {
      if (!(item.unit === "show" || item.unit === "season") || isSpecial(item) || item.plays < 1) return false;
      const { airedRegular: aired, watchedRegular: watched } = item;
      return aired != null && watched != null && aired > 0 && watched < aired;
    }
    case "caughtUp": {
      if (!(item.unit === "show" || item.unit === "season") || isSpecial(item)) return false;
      const { airedRegular: aired, watchedRegular: watched } = item;
      return aired != null && watched != null && aired > 0 && watched >= aired;
    }
    case "watchlist":
      return item.watchlisted;
    case "rated":
      return item.rating != null && item.rating > 0;
  }
}

export function watchStatuses(item: MediaItem): WatchStatus[] {
  return WATCH_STATUSES.filter((s) => hasWatchStatus(item, s));
}

// ---------------------------------------------------------------------------
// Common accessors over books and media
// ---------------------------------------------------------------------------

export const itemUnit = (x: LibraryItem): Unit => (isMedia(x) ? x.unit : "book");
export const itemTitle = (x: LibraryItem): string => (isMedia(x) ? mediaTitle(x) : x.title);
/** Secondary lines: authors for books, subtitle lines otherwise. */
export const itemSubtitle = (x: LibraryItem): string[] => (isMedia(x) ? x.subtitle : x.authors);
export const itemImage = (x: LibraryItem): CoverImage | null => x.image;
export const itemYear = (x: LibraryItem): number | null => x.releaseYear;
export const itemGenres = (x: LibraryItem): string[] => x.genres;
/** Times read or watched. */
export const itemCount = (x: LibraryItem): number => (isMedia(x) ? x.plays : x.readCount);
export const itemLastFinished = (x: LibraryItem): string | null => (isMedia(x) ? x.lastWatched : x.lastRead);
export const itemRemoved = (x: LibraryItem): boolean => x.removed;
