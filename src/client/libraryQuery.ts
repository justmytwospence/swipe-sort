import type { Me } from "./library";
import type { Book } from "@/domain/types";
import { hasWatchStatus, mediaTitle, type MediaItem, type MediaUnit } from "@/domain/media";
import { collectionsOf, isConnection, SOURCE_IDS, unitSpec, type Collection, type SourceId } from "@/domain/registry";
import type { WatchStatus } from "@/domain/types";

export type SortKey = "title" | "author" | "added" | "read" | "rating";
export const SORTS: { key: SortKey; label: string; dir: "asc" | "desc" }[] = [
  { key: "title", label: "Title", dir: "asc" },
  { key: "author", label: "Author", dir: "asc" },
  { key: "added", label: "Date added", dir: "desc" },
  { key: "read", label: "Last read", dir: "desc" },
  { key: "rating", label: "Your rating", dir: "desc" },
];

export type MediaSort = "title" | "year" | "watched" | "plays" | "rating" | "file";
export const MEDIA_SORTS: { key: MediaSort; label: string; dir: "asc" | "desc" }[] = [
  { key: "title", label: "Title", dir: "asc" },
  { key: "year", label: "Year", dir: "desc" },
  { key: "watched", label: "Last watched", dir: "desc" },
  { key: "plays", label: "Times watched", dir: "desc" },
  { key: "rating", label: "Your rating", dir: "desc" },
];
export const FILE_SORTS: { key: MediaSort; label: string; dir: "asc" | "desc" }[] = [
  { key: "file", label: "File order", dir: "asc" },
  { key: "title", label: "Title", dir: "asc" },
];

/** The sorts a unit has, in its own words ("Last played"). One a unit records nothing for is left out. */
export function mediaSorts(unit: MediaUnit): typeof MEDIA_SORTS {
  if (unit === "item") return FILE_SORTS;
  const { copy, ruleFields } = unitSpec(unit);
  const words: Partial<Record<MediaSort, string>> = { watched: `Last ${copy.finished}`, plays: `Times ${copy.finished}` };
  return MEDIA_SORTS.filter((s) => s.key !== "rating" || ruleFields.includes("rating")).map((s) => ({ ...s, label: words[s.key] ?? s.label }));
}

/** Collections this account has: Books once Hardcover was linked, Movies and TV once Trakt was, Music once Last.fm was, Imports once a file was imported. */
export function collectionOptions(me: Me | null, bookCount: number, imports: number): Collection[] {
  const c = me?.connections;
  const has = (id: SourceId) => {
    if (isConnection(id)) {
      const state = c?.[id]?.state;
      // Until the account is known, it's a book reader (every account before SwipeSort).
      return id === "hardcover" ? !c || state !== "none" || bookCount > 0 : !!state && state !== "none";
    }
    return imports > 0;
  };
  return SOURCE_IDS.filter(has).flatMap(collectionsOf);
}

type CommonQuery = { dq: string; genres: string[]; showRemoved: boolean; dir: "asc" | "desc" };
export function queryBooks(books: readonly Book[], { dq, genres, showRemoved, dir, sort, status, forms, classes, unknownForm }: CommonQuery & { sort: SortKey; status: number[]; forms: string[]; classes: string[]; unknownForm: boolean }): Book[] {
  const needle = dq.trim().toLowerCase();
  const out = books.filter((b) => {
    if (b.removed && !showRemoved) return false;
    if (status.length && !status.includes(b.status)) return false;
    if (forms.length && !forms.includes(b.form)) return false;
    if (classes.length && !classes.includes(b.classification)) return false;
    if (genres.length && !genres.some((g) => b.genres.includes(g))) return false;
    if (unknownForm && b.form !== "unknown") return false;
    if (needle && !b.title.toLowerCase().includes(needle) && !b.authors.some((a) => a.toLowerCase().includes(needle))) return false;
    return true;
  });
  const key = (b: Book): string | number | null => (sort === "title" ? b.title : sort === "author" ? b.authors[0] ?? null : sort === "added" ? b.dateAdded : sort === "read" ? b.lastRead : b.rating);
  out.sort((a, b) => {
    const x = key(a);
    const y = key(b);
    if (x == null && y == null) return a.title.localeCompare(b.title);
    if (x == null) return 1;
    if (y == null) return -1;
    const c = typeof x === "number" ? x - (y as number) : String(x).localeCompare(String(y));
    return (dir === "asc" ? c : -c) || a.title.localeCompare(b.title);
  });
  return out;
}

export function queryMedia(items: readonly MediaItem[], { dq, genres, showRemoved, dir, sort, statuses }: CommonQuery & { sort: MediaSort; statuses: WatchStatus[] }): MediaItem[] {
  const needle = dq.trim().toLowerCase();
  const out = items.filter((m) => {
    if (m.removed && !showRemoved) return false;
    if (statuses.length && !statuses.some((s) => hasWatchStatus(m, s))) return false;
    if (genres.length && !genres.some((g) => m.genres.includes(g))) return false;
    if (needle && !mediaTitle(m).toLowerCase().includes(needle) && !m.subtitle.some((x) => x.toLowerCase().includes(needle))) return false;
    return true;
  });
  const key = (m: MediaItem): string | number | null =>
    sort === "title" ? mediaTitle(m) : sort === "year" ? m.releaseYear : sort === "watched" ? m.lastWatched : sort === "plays" ? m.plays : sort === "rating" ? m.rating : m.id;
  out.sort((a, b) => {
    const x = key(a);
    const y = key(b);
    if (x == null && y == null) return mediaTitle(a).localeCompare(mediaTitle(b));
    if (x == null) return 1;
    if (y == null) return -1;
    const c = typeof x === "number" ? x - (y as number) : String(x).localeCompare(String(y));
    return (dir === "asc" ? c : -c) || mediaTitle(a).localeCompare(mediaTitle(b));
  });
  return out;
}

export function groupLabelUpdates(books: readonly Book[], label: string): Map<string, number[]> {
  const groups = new Map<string, number[]>();
  for (const b of books) {
    const next = b.labels.some((l) => l.toLowerCase() === label.toLowerCase()) ? b.labels : [...b.labels, label];
    const k = JSON.stringify(next);
    groups.set(k, [...(groups.get(k) ?? []), b.id]);
  }
  return groups;
}

export function selectionDraft(unit: MediaUnit | "book", importId: string | null, ids: readonly number[]) {
  return {
    path: unit === "book" ? "/new?template=blank&include=1" : `/new?type=${unit}&include=1${unit === "item" && importId ? `&import=${encodeURIComponent(importId)}` : ""}`,
    ids: [...new Set(ids)],
  };
}
