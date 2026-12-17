// Turns a shelf's member books into disjoint competitors: single books, series stacks or custom groups.

import type { Book, Entity, EntityKey, Grouping } from "./types";
import { mediaKey, mediaTitle, type MediaItem } from "./media";

export type Grouped = {
  entities: Entity[];
  /** Book id -> competitor key. */
  bookToKey: Map<number, EntityKey>;
  /** Books in several series, with the series that was chosen. */
  collisions: { bookId: number; title: string; series: { id: number; name: string }[]; chosen: number }[];
};

/** The series a book is grouped under: explicit choice, featured series, then lowest id. */
export function primarySeries(book: Book, grouping: Grouping): { id: number; name: string; position: number | null } | null {
  if (!book.series.length) return null;
  const choice = grouping.seriesChoice[String(book.id)];
  const chosen = (choice != null && book.series.find((s) => s.id === choice)) || book.series.find((s) => s.featured) || [...book.series].sort((a, b) => a.id - b.id)[0];
  return chosen;
}

export function group(members: Book[], grouping: Grouping): Grouped {
  const bookToKey = new Map<number, EntityKey>();
  const buckets = new Map<EntityKey, { kind: Entity["kind"]; name: string; books: { book: Book; pos: number | null }[] }>();
  const collisions: Grouped["collisions"] = [];
  const memberIds = new Set(members.map((b) => b.id));
  const customOf = new Map<number, (typeof grouping.custom)[number]>();
  for (const g of grouping.custom) for (const id of g.bookIds) if (memberIds.has(id) && !customOf.has(id)) customOf.set(id, g);

  const put = (key: EntityKey, kind: Entity["kind"], name: string, book: Book, pos: number | null) => {
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = { kind, name, books: [] }));
    b.books.push({ book, pos });
    bookToKey.set(book.id, key);
  };

  // First pass: decide series grouping candidates.
  const seriesMembers = new Map<number, number>();
  for (const book of members) {
    if (customOf.has(book.id)) continue;
    const s = primarySeries(book, grouping);
    if (!s) continue;
    if (book.series.length > 1) collisions.push({ bookId: book.id, title: book.title, series: book.series.map((x) => ({ id: x.id, name: x.name })), chosen: s.id });
    const policy = grouping.seriesOverrides[String(s.id)] ?? grouping.series;
    if (policy === "group") seriesMembers.set(s.id, (seriesMembers.get(s.id) ?? 0) + 1);
  }

  for (const book of members) {
    const custom = customOf.get(book.id);
    if (custom) {
      put(`g:${custom.id}`, "custom", custom.name, book, custom.bookIds.indexOf(book.id));
      continue;
    }
    const s = primarySeries(book, grouping);
    if (s && (seriesMembers.get(s.id) ?? 0) >= 2) {
      put(`s:${s.id}`, "series", s.name, book, s.position);
      continue;
    }
    put(`b:${book.id}`, "book", book.title, book, null);
  }

  const entities: Entity[] = [];
  for (const [key, b] of buckets) {
    const books = b.books.slice().sort((x, y) => (x.pos ?? Infinity) - (y.pos ?? Infinity) || x.book.title.localeCompare(y.book.title));
    const authors: string[] = [];
    for (const { book } of books) for (const a of book.authors) if (!authors.includes(a)) authors.push(a);
    entities.push({
      key,
      kind: b.kind,
      name: b.name,
      authors: authors.slice(0, 4),
      bookIds: books.map((x) => x.book.id),
      covers: books.slice(0, 4).map((x) => x.book.image),
    });
  }
  entities.sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
  return { entities, bookToKey, collisions };
}

/**
 * Competitors for a non-book pile: one `m:<localId>` item per member, never grouped. Same result shape
 * as `group` (`bookToKey` maps local media ids; there are no series collisions).
 */
export function mediaEntities(members: MediaItem[]): Grouped {
  const bookToKey = new Map<number, EntityKey>();
  const entities: Entity[] = members.map((item) => {
    const key = mediaKey(item.id);
    bookToKey.set(item.id, key);
    return { key, kind: "item", name: mediaTitle(item), authors: item.subtitle.slice(0, 4), bookIds: [item.id], covers: [item.image] };
  });
  entities.sort((a, b) => a.name.localeCompare(b.name) || a.bookIds[0] - b.bookIds[0]);
  return { entities, bookToKey, collisions: [] };
}
