import { describe, expect, it } from "vitest";
import { groupLabelUpdates, queryBooks, queryMedia, selectionDraft } from "@/client/libraryQuery";
import type { Book } from "@/domain/types";
import type { MediaItem } from "@/domain/media";

const makeBook = (over: Partial<Book>): Book => ({
  id: 1, userBookId: 1, title: "", slug: null, authors: [], pages: 300, releaseYear: 2000, category: 1,
  form: "novel", formSource: "hardcover", classification: "fiction", classificationSource: "hardcover",
  genres: [], tags: [], series: [], image: null, status: 3, rating: 4, dateAdded: null, firstRead: null,
  lastRead: null, readCount: 1, privacy: 1, lists: [], labels: [], removed: false, ...over,
});
const books = [
  { id: 1, title: "Dune", authors: ["Frank Herbert"], form: "novel", classification: "fiction", status: 3, genres: ["Science Fiction"], labels: ["Favorites"], rating: 5 },
  { id: 2, title: "Early Histories", authors: [], form: "unknown", classification: "nonfiction", status: 1, genres: ["History"], labels: [], rating: null },
  { id: 3, title: "Older Dune", authors: ["Frank Herbert"], form: "novel", classification: "fiction", status: 3, genres: ["Science Fiction"], labels: [], removed: true, rating: 5 },
].map((book) => makeBook(book as Partial<Book>));
const bookQuery = { dq: "", genres: [], showRemoved: false, dir: "asc", sort: "title", status: [], forms: [], classes: [], unknownForm: false } as const;
const defaults = { ...bookQuery, genres: [] as string[], status: [] as number[], forms: [] as string[], classes: [] as string[] };

const media = [
  { id: 1, unit: "movie", title: "Dune", subtitle: ["Denis Villeneuve"], releaseYear: 2021, plays: 1, genres: ["Drama"], removed: false },
  { id: 2, unit: "movie", title: "Heat", subtitle: ["Michael Mann"], releaseYear: 1995, plays: 2, genres: ["Drama"], removed: false },
  { id: 3, unit: "movie", title: "Dune II", subtitle: ["Denis Villeneuve"], releaseYear: 2024, plays: 1, genres: ["Drama"], removed: true },
] as MediaItem[];

describe("shared library queries", () => {
  it("searches names and authors, applies all chosen book filters and defaults to hiding removed titles", () => {
    expect(queryBooks(books, { ...defaults, dq: "herbert", genres: ["Science Fiction"], forms: ["novel"], classes: ["fiction"], status: [3] }).map((b) => b.id)).toEqual([1]);
    expect(queryBooks(books, { ...defaults, unknownForm: true }).map((b) => b.id)).toEqual([2]);
    expect(queryBooks(books, { ...defaults, showRemoved: true, sort: "rating", dir: "desc" }).map((b) => b.id)).toEqual([1, 3, 2]);
  });

  it("queries media titles and subtitles and sorts chronologically", () => {
    expect(queryMedia(media, { dq: "Drama", genres: [], showRemoved: false, dir: "asc", sort: "year", statuses: [] })).toEqual([]);
    expect(queryMedia(media, { dq: "", genres: ["Drama"], showRemoved: false, dir: "asc", sort: "year", statuses: [] }).map((m) => m.id)).toEqual([2, 1]);
    expect(queryMedia(media, { dq: "denis", genres: [], showRemoved: true, dir: "desc", sort: "year", statuses: [] }).map((m) => m.id)).toEqual([3, 1]);
  });

  it("preserves mixed labels, deduplicates the new label ignoring case, and scopes drafts to an import", () => {
    expect([...groupLabelUpdates(books, "favorites")]).toEqual([["[\"Favorites\"]", [1]], ["[\"favorites\"]", [2, 3]]]);
    expect(selectionDraft("item", "a/b", [2, 2, 3])).toEqual({ path: "/new?type=item&include=1&import=a%2Fb", ids: [2, 3] });
    expect(selectionDraft("season", null, [2]).path).toBe("/new?type=season&include=1");
  });
});
