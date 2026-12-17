import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { call, freshDb, keyOf, LIBRARY, seedAccount, sessionFor, testEnv } from "./support";
import { db } from "@/server/db";
import { promoteMedia, type MediaUpsert } from "@/server/library";
import { mediaEntities } from "@/domain/entities";
import {
  hasWatchStatus,
  isSpecial,
  MediaData,
  mediaCopy,
  mediaTitle,
  normalizedRating,
  unitOf,
  watchStatuses,
  type MediaDataInput,
  type MediaItem,
  type MediaUnit,
} from "@/domain/media";
import { matchesMedia, resolveMedia, validateConfig, validateRule } from "@/domain/rules";
import { TEMPLATES, templatesFor } from "@/domain/templates";
import { Clause, defaultConfig, EntityKey, ShelfConfig, type RuleGroup } from "@/domain/types";
import { ratingPrior } from "@/engine/model";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

let nextId = 1;
function item(unit: MediaUnit, data: MediaDataInput, extra: Partial<MediaItem> = {}): MediaItem {
  const { artwork: _artwork, ...d } = MediaData.parse(data);
  return { ...d, id: nextId++, unit, source: unit === "item" ? "import" : "trakt", importId: null, removed: false, ...extra };
}
const rule = (...children: RuleGroup["children"]): RuleGroup => ({ kind: "group", mode: "all", children });
const cfg = (unit: MediaUnit, partial: Partial<ShelfConfig> = {}) => defaultConfig({ unit, ...partial });

// ---------------------------------------------------------------------------
// Domain
// ---------------------------------------------------------------------------

describe("units and copy", () => {
  it("defaults an absent unit to book and keeps old configs valid", () => {
    expect(unitOf(defaultConfig())).toBe("book");
    expect(unitOf({ unit: "season" })).toBe("season");
    const legacy = ShelfConfig.parse(JSON.parse(JSON.stringify(defaultConfig())));
    expect(legacy.unit).toBeUndefined();
    expect(() => ShelfConfig.parse({ ...defaultConfig(), unit: "album" })).toThrow();
    expect(() => ShelfConfig.parse({ ...defaultConfig(), extra: true })).toThrow();
    expect(ShelfConfig.parse({ ...defaultConfig(), unit: "item", importId: randomUUID() }).unit).toBe("item");
  });

  it("gives every unit its own words and TV units one visible type", () => {
    expect(mediaCopy("book")).toMatchObject({ singular: "book", plural: "books", finished: "read", question: "Which book did you like more?", type: "Books" });
    expect(mediaCopy("movie")).toMatchObject({ singular: "movie", finished: "watched", type: "Movies" });
    expect(["show", "season", "episode"].map((u) => mediaCopy(u as MediaUnit).type)).toEqual(["TV", "TV", "TV"]);
    expect(mediaCopy("item")).toMatchObject({ singular: "item", question: "Which do you prefer?" });
  });

  it("accepts m: entity keys next to the existing ones", () => {
    for (const k of ["b:1", "s:2", `g:${randomUUID()}`, "m:1", "m:123456"]) expect(EntityKey.safeParse(k).success).toBe(true);
    for (const k of ["m:", "m:x", "m:-1", "x:1"]) expect(EntityKey.safeParse(k).success).toBe(false);
  });

  it("titles seasons, specials and episodes with their show", () => {
    const show = { id: 7, name: "Severance" };
    expect(mediaTitle(item("season", { title: "Season 2", show, seasonNumber: 2 }))).toBe("Severance · Season 2");
    expect(mediaTitle(item("season", { title: "Specials", show, seasonNumber: 0 }))).toBe("Severance · Specials");
    expect(mediaTitle(item("episode", { title: "Good News About Hell", show, seasonNumber: 1, episodeNumber: 1 }))).toBe("Severance · S01E01 · Good News About Hell");
    expect(mediaTitle(item("movie", { title: "Arrival" }))).toBe("Arrival");
  });

  it("normalizes provider ratings to 0–5 for the weak ratings seed only", () => {
    const m = item("movie", { title: "Heat", rating: 8 });
    expect(m.rating).toBe(8);
    expect(normalizedRating(m)).toBe(4);
    expect(normalizedRating(item("movie", { title: "Unrated" }))).toBeNull();
  });
});

describe("watch status", () => {
  const show = { id: 1, name: "Show" };
  it("watched is at least one play; unwatched is none; watchlist and rated are independent", () => {
    const never = item("movie", { title: "A", watchlisted: true });
    expect(watchStatuses(never)).toEqual(["unwatched", "watchlist"]);
    const ratedOnly = item("movie", { title: "B", rating: 6 });
    expect(watchStatuses(ratedOnly)).toEqual(["unwatched", "rated"]);
    const seen = item("movie", { title: "C", plays: 2, watchlisted: true, rating: 9 });
    expect(watchStatuses(seen)).toEqual(["watched", "watchlist", "rated"]);
  });

  it("a show is watched after any episode, never complete from one episode, a rating or the watchlist", () => {
    const one = item("show", { title: "S", show, plays: 1, airedRegular: 10, watchedRegular: 1, rating: 10, watchlisted: true });
    expect(hasWatchStatus(one, "watched")).toBe(true);
    expect(hasWatchStatus(one, "inProgress")).toBe(true);
    expect(hasWatchStatus(one, "caughtUp")).toBe(false);
  });

  it("caught up needs every known aired regular episode watched with a positive denominator", () => {
    expect(hasWatchStatus(item("show", { title: "S", show, plays: 12, airedRegular: 10, watchedRegular: 10 }), "caughtUp")).toBe(true);
    expect(hasWatchStatus(item("season", { title: "S", show, seasonNumber: 1, plays: 8, airedRegular: 8, watchedRegular: 8 }), "caughtUp")).toBe(true);
    // Unknown or zero denominators are never complete, and never "in progress" either.
    for (const counts of [{ airedRegular: null, watchedRegular: 4 }, { airedRegular: 10, watchedRegular: null }, { airedRegular: 0, watchedRegular: 0 }]) {
      const s = item("show", { title: "S", show, plays: 4, ...counts });
      expect(hasWatchStatus(s, "caughtUp")).toBe(false);
      expect(hasWatchStatus(s, "inProgress")).toBe(false);
      expect(hasWatchStatus(s, "watched")).toBe(true);
    }
  });

  it("in progress needs a start and a known unwatched aired regular episode", () => {
    expect(hasWatchStatus(item("show", { title: "S", show, plays: 0, airedRegular: 10, watchedRegular: 0 }), "inProgress")).toBe(false);
    expect(hasWatchStatus(item("show", { title: "S", show, plays: 3, airedRegular: 10, watchedRegular: 3 }), "inProgress")).toBe(true);
  });

  it("keeps specials separate from regular completion", () => {
    const specials = item("season", { title: "Specials", show, seasonNumber: 0, plays: 3, airedRegular: 3, watchedRegular: 3 });
    expect(isSpecial(specials)).toBe(true);
    expect(hasWatchStatus(specials, "watched")).toBe(true);
    expect(hasWatchStatus(specials, "caughtUp")).toBe(false);
    expect(hasWatchStatus(specials, "inProgress")).toBe(false);
    expect(isSpecial(item("episode", { title: "Xmas", show, seasonNumber: 0, episodeNumber: 1 }))).toBe(true);
    // Movies and episodes have no progress, whatever their counts say.
    expect(hasWatchStatus(item("movie", { title: "M", plays: 1, airedRegular: 2, watchedRegular: 1 }), "inProgress")).toBe(false);
  });
});

describe("media rules", () => {
  const show = { id: 77, name: "The Bear" };
  const movies = [
    item("movie", { title: "Arrival", genres: ["Science Fiction", "Drama"], releaseYear: 2016, rating: 9, plays: 2, firstWatched: "2017-01-02T20:00:00.000Z", lastWatched: "2023-05-01T21:00:00.000Z" }),
    item("movie", { title: "Heat", genres: ["Crime"], releaseYear: 1995, rating: 7, plays: 1, lastWatched: "2020-03-03" }),
    item("movie", { title: "Dune", genres: ["Science Fiction"], releaseYear: null, watchlisted: true }),
  ];
  const titles = (r: RuleGroup) => movies.filter((m) => matchesMedia(m, r)).map((m) => m.title);

  it("supports every clause mode a movie has", () => {
    expect(titles(rule({ field: "genre", op: "any", values: ["science fiction"] }))).toEqual(["Arrival", "Dune"]);
    expect(titles(rule({ field: "genre", op: "all", values: ["Science Fiction", "Drama"] }))).toEqual(["Arrival"]);
    expect(titles(rule({ field: "genre", op: "none", values: ["Crime"] }))).toEqual(["Arrival", "Dune"]);
    expect(titles(rule({ field: "releaseYear", op: "range", min: 2000, max: null }))).toEqual(["Arrival"]);
    expect(titles(rule({ field: "releaseYear", op: "unknown" }))).toEqual(["Dune"]);
    expect(titles(rule({ field: "rating", op: "range", min: 8, max: 10 }))).toEqual(["Arrival"]);
    expect(titles(rule({ field: "rating", op: "unknown" }))).toEqual(["Dune"]);
    expect(titles(rule({ field: "playCount", op: "range", min: 2, max: null }))).toEqual(["Arrival"]);
    expect(titles(rule({ field: "lastWatched", op: "range", from: "2023-05-01", to: "2023-05-01" }))).toEqual(["Arrival"]);
    expect(titles(rule({ field: "firstWatched", op: "unknown" }))).toEqual(["Heat", "Dune"]);
    expect(titles(rule({ field: "watchStatus", op: "any", values: ["watched"] }))).toEqual(["Arrival", "Heat"]);
    expect(titles(rule({ field: "watchStatus", op: "none", values: ["watched"] }))).toEqual(["Dune"]);
    expect(titles(rule({ field: "watchStatus", op: "any", values: ["watchlist", "rated"] }))).toEqual(["Arrival", "Heat", "Dune"]);
  });

  it("nests All, Any and Not groups", () => {
    const r: RuleGroup = rule(
      { kind: "group", mode: "any", children: [{ field: "genre", op: "any", values: ["Crime"] }, { field: "watchStatus", op: "any", values: ["watchlist"] }] },
      { kind: "group", mode: "not", children: [{ field: "releaseYear", op: "range", min: 1990, max: 1999 }] },
    );
    expect(titles(r)).toEqual(["Dune"]);
    expect(titles({ kind: "group", mode: "any", children: [] })).toEqual(["Arrival", "Heat", "Dune"]);
  });

  it("filters TV by show and season number", () => {
    const eps = [
      item("episode", { title: "System", show, seasonNumber: 1, episodeNumber: 1, plays: 1 }),
      item("episode", { title: "Beef", show, seasonNumber: 2, episodeNumber: 1 }),
      item("episode", { title: "Special", show, seasonNumber: 0, episodeNumber: 1 }),
      item("episode", { title: "Other", show: { id: 5, name: "Other show" }, seasonNumber: 1, episodeNumber: 1 }),
    ];
    const pick = (r: RuleGroup) => eps.filter((e) => matchesMedia(e, r)).map((e) => e.title);
    expect(pick(rule({ field: "showId", op: "in", values: [77] }))).toEqual(["System", "Beef", "Special"]);
    expect(pick(rule({ field: "showId", op: "notIn", values: [77] }))).toEqual(["Other"]);
    expect(pick(rule({ field: "seasonNumber", op: "range", min: 1, max: 1 }))).toEqual(["System", "Other"]);
    expect(pick(rule({ field: "seasonNumber", op: "range", min: 1, max: null }, { field: "showId", op: "in", values: [77] }))).toEqual(["System", "Beef"]);
  });

  it("rejects fields and statuses a unit does not have, on the server too", () => {
    const clause = (c: unknown) => rule(Clause.parse(c));
    expect(validateRule(clause({ field: "form", op: "in", values: ["novel"] }), "movie")).toMatch(/isn't available for movies/);
    expect(validateRule(clause({ field: "watchStatus", op: "any", values: ["watched"] }), "book")).toMatch(/isn't available for books/);
    expect(validateRule(clause({ field: "watchStatus", op: "any", values: ["inProgress"] }), "movie")).toMatch(/watch status/);
    expect(validateRule(clause({ field: "watchStatus", op: "any", values: ["caughtUp"] }), "episode")).toMatch(/watch status/);
    expect(validateRule(clause({ field: "watchStatus", op: "any", values: ["inProgress", "caughtUp"] }), "season")).toBeNull();
    expect(validateRule(clause({ field: "showId", op: "in", values: [1] }), "movie")).not.toBeNull();
    expect(validateRule(clause({ field: "showId", op: "in", values: [1] }), "show")).toBeNull();
    expect(validateRule(clause({ field: "seasonNumber", op: "range", min: 1 }), "show")).not.toBeNull();
    expect(validateRule(clause({ field: "seasonNumber", op: "range", min: 1 }), "episode")).toBeNull();
    expect(validateRule(clause({ field: "genre", op: "any", values: ["x"] }), "item")).not.toBeNull();
    expect(validateRule(clause({ field: "status", op: "in", values: [3] }), "book")).toBeNull();
    // Nested clauses are checked too.
    expect(validateRule(rule({ kind: "group", mode: "not", children: [{ field: "pages", op: "range", min: 1 }] }), "movie")).not.toBeNull();
  });

  it("rejects grouping and import mismatches for non-book configs", () => {
    expect(validateConfig(cfg("movie"))).toBeNull();
    expect(validateConfig(cfg("movie", { grouping: { series: "group", seriesOverrides: {}, seriesChoice: {}, custom: [] } }))).toMatch(/Grouping/);
    expect(validateConfig(cfg("show", { grouping: { series: "individual", seriesOverrides: {}, seriesChoice: {}, custom: [{ id: randomUUID(), name: "G", bookIds: [1, 2] }] } }))).toMatch(/Grouping/);
    expect(validateConfig(cfg("item"))).toMatch(/import/);
    expect(validateConfig(cfg("movie", { importId: randomUUID() }))).toMatch(/import/);
    expect(validateConfig(cfg("item", { importId: randomUUID() }))).toBeNull();
    expect(validateConfig(defaultConfig({ grouping: { series: "group", seriesOverrides: {}, seriesChoice: {}, custom: [] } }))).toBeNull();
  });
});

describe("media membership and entities", () => {
  const importA = randomUUID();
  const importB = randomUUID();
  const lib = [
    item("movie", { title: "One" }),
    item("movie", { title: "Two" }),
    item("movie", { title: "Gone" }, { removed: true }),
    item("show", { title: "A show" }),
    item("item", { title: "Row A" }, { importId: importA }),
    item("item", { title: "Row B" }, { importId: importB }),
  ];
  const [one, two, gone, aShow, rowA, rowB] = lib;

  it("filters by unit and import before rules, includes, omissions and frozen ids", () => {
    const live = resolveMedia(cfg("movie"), lib);
    expect(live.members.map((m) => m.title)).toEqual(["One", "Two"]);
    const frozen = resolveMedia(cfg("movie", { membership: { mode: "frozen", bookIds: [one.id, gone.id, aShow.id, 999_999] } }), lib);
    expect(frozen.members.map((m) => m.id)).toEqual([one.id]);
    expect(frozen.unavailable.sort()).toEqual([gone.id, aShow.id, 999_999].sort());
    const adjusted = resolveMedia(cfg("movie", { include: [aShow.id], omit: [two.id] }), lib);
    expect(adjusted.members.map((m) => m.id)).toEqual([one.id]);
    expect(adjusted.omitted).toEqual([two.id]);
    expect(adjusted.unavailable).toEqual([aShow.id]);
    const imported = resolveMedia(cfg("item", { importId: importA }), lib);
    expect(imported.members.map((m) => m.id)).toEqual([rowA.id]);
    expect(resolveMedia(cfg("item", { importId: importA, include: [rowB.id] }), lib).unavailable).toEqual([rowB.id]);
  });

  it("makes one ungrouped m: competitor per member", () => {
    const g = mediaEntities([two, one]);
    expect(g.entities.map((e) => e.key)).toEqual([`m:${one.id}`, `m:${two.id}`]);
    expect(g.entities.every((e) => e.kind === "item" && e.bookIds.length === 1)).toBe(true);
    expect(g.bookToKey.get(one.id)).toBe(`m:${one.id}`);
    expect(g.collisions).toEqual([]);
  });
});

describe("templates", () => {
  it("keeps book templates and offers screen presets that start from everything", () => {
    expect(templatesFor("book")).toBe(TEMPLATES);
    expect(templatesFor("movie").map((t) => t.id)).toEqual(["all", "watched", "watchlist", "rated"]);
    expect(templatesFor("show").map((t) => t.id)).toEqual(["all", "watched", "watchlist", "in-progress", "rated"]);
    expect(templatesFor("season").map((t) => t.id)).toContain("in-progress");
    expect(templatesFor("episode").map((t) => t.id)).not.toContain("in-progress");
    expect(templatesFor("item")).toEqual([]);
    for (const u of ["movie", "show", "season", "episode"] as const) {
      const ts = templatesFor(u);
      expect(ts[0].config.rule.children).toEqual([]);
      for (const t of ts) {
        expect(t.config.unit).toBe(u);
        expect(validateConfig(t.config)).toBeNull();
        expect(ShelfConfig.safeParse(t.config).success).toBe(true);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

const promote = (owner: string, unit: "movie" | "show" | "season" | "episode", rows: MediaUpsert[]) => db().transaction((tx) => promoteMedia(tx, owner, "trakt", unit, rows));
const mv = (key: string, title: string, data: Partial<MediaDataInput> = {}): MediaUpsert => ({ externalKey: key, data: { title, ...data } });
const MOVIES = [
  mv("1", "Arrival", { plays: 2, rating: 9, genres: ["Science Fiction"], artwork: "https://walter-r2.trakt.tv/images/movies/1/posters/thumb/a.jpg.webp" }),
  mv("2", "Heat", { plays: 1, rating: 6 }),
  mv("3", "Dune", { watchlisted: true }),
  mv("4", "Paterson", { plays: 1 }),
];

describe("media library and piles API", () => {
  let owner: string;
  let session: string;
  beforeEach(async () => {
    testEnv();
    const database = await freshDb();
    owner = await seedAccount(database);
    session = await sessionFor(database, owner);
  });

  const create = async (name: string, config: ShelfConfig, s = session) => call("POST", "/api/shelves", { session: s, body: { name, question: "Which movie did you like more?", config } });
  const shelfOf = (id: string, s = session) => call("GET", `/api/shelves/${id}`, { session: s });
  const judgeCurrent = async (id: string) => {
    const s = await shelfOf(id);
    const p = s.body.round.prompt;
    return call("POST", `/api/shelves/${id}/actions`, { session, body: { actionId: randomUUID(), revision: s.body.shelf.revision, action: { t: "judge", a: p.a, b: p.b, r: "a" } } });
  };
  const ids = async () => {
    const { rows } = await db().query<{ id: string; external_key: string; unit: string }>("SELECT id, external_key, unit FROM media_items WHERE account_id = $1 ORDER BY id", [owner]);
    return new Map(rows.map((r) => [`${r.unit}:${r.external_key}`, Number(r.id)]));
  };

  it("promotes provider rows, reusing local ids and soft-removing only the same source and unit", async () => {
    const rev0 = (await db().query<{ library_revision: number }>("SELECT library_revision FROM accounts WHERE id = $1", [owner])).rows[0].library_revision;
    const first = await promote(owner, "movie", MOVIES);
    await promote(owner, "show", [mv("10", "The Bear", { show: { id: 10, name: "The Bear" } })]);
    const before = await ids();
    expect(first.ids.get("1")).toBe(before.get("movie:1"));

    const second = await promote(owner, "movie", MOVIES.filter((m) => m.externalKey !== "2"));
    expect(second.removed).toEqual([before.get("movie:2")]);
    expect(second.libraryRevision).toBe(rev0 + 3);
    const { rows } = await db().query<{ external_key: string; unit: string; removed: boolean }>("SELECT external_key, unit, removed_at IS NOT NULL AS removed FROM media_items WHERE account_id = $1 ORDER BY id", [owner]);
    expect(rows.filter((r) => r.removed).map((r) => `${r.unit}:${r.external_key}`)).toEqual(["movie:2"]);
    // Books are never touched by a media promotion.
    expect((await db().query("SELECT 1 FROM library WHERE account_id = $1 AND removed_at IS NOT NULL", [owner])).rows).toHaveLength(0);

    const third = await promote(owner, "movie", MOVIES);
    expect(third.ids.get("2")).toBe(before.get("movie:2"));
    expect(third.removed).toEqual([]);
    expect(await ids()).toEqual(before);
  });

  it("rejects an invalid row and keeps the last complete snapshot", async () => {
    await promote(owner, "movie", MOVIES);
    await expect(promote(owner, "movie", [mv("1", "")])).rejects.toThrow();
    const { rows } = await db().query("SELECT 1 FROM media_items WHERE account_id = $1 AND removed_at IS NULL", [owner]);
    expect(rows).toHaveLength(4);
  });

  it("pages /api/library by unit and keeps the old book default", async () => {
    await promote(owner, "movie", MOVIES);
    const books = await call("GET", "/api/library", { session });
    expect(books.status).toBe(200);
    expect(books.body.books).toHaveLength(LIBRARY.length);
    expect(books.body.lists).toEqual([]);
    expect(books.body.items).toBeUndefined();
    const p1 = await call("GET", "/api/library?unit=movie&offset=0&limit=3", { session });
    expect(p1.status).toBe(200);
    expect(p1.body.unit).toBe("movie");
    expect(p1.body.items.map((i: MediaItem) => i.title)).toEqual(["Arrival", "Heat", "Dune"]);
    expect(p1.body.next).toBe(3);
    const p2 = await call("GET", "/api/library?unit=movie&offset=3&limit=3", { session });
    expect(p2.body.items.map((i: MediaItem) => i.title)).toEqual(["Paterson"]);
    expect(p2.body.next).toBeNull();
    // Provider artwork is served by id; the CDN URL never reaches the browser.
    const arrival = p1.body.items[0];
    expect(arrival.image.url).toBe(`/api/artwork/${arrival.id}`);
    expect(JSON.stringify(p1.body)).not.toContain("walter-r2");
    expect(arrival).toMatchObject({ unit: "movie", source: "trakt", plays: 2, rating: 9, ratingMax: 10, removed: false, importId: null });
    expect((await call("GET", "/api/library?unit=show", { session })).body.items).toEqual([]);
    expect((await call("GET", "/api/library?unit=album", { session })).status).toBe(422);
    expect((await call("GET", `/api/library?unit=movie&importId=${randomUUID()}`, { session })).status).toBe(422);
    expect((await call("GET", "/api/library?unit=movie")).status).toBe(401);
  });

  it("keeps owners apart and lets media ids overlap book ids", async () => {
    await promote(owner, "movie", MOVIES);
    const movieIds = [...(await ids()).values()];
    // Fresh identity starts at 1, so media ids collide numerically with Hardcover book ids 1–9.
    expect(movieIds.some((id) => LIBRARY.some((b) => b.id === id))).toBe(true);
    const books = await create("Books", defaultConfig());
    const movies = await create("Movies", defaultConfig({ unit: "movie" }));
    expect(books.status).toBe(201);
    expect(movies.status).toBe(201);
    const b = await shelfOf(books.body.id);
    const m = await shelfOf(movies.body.id);
    expect(b.body.entities.every((e: { key: string }) => e.key.startsWith("b:"))).toBe(true);
    expect(m.body.entities.map((e: { key: string }) => e.key).sort()).toEqual(movieIds.map((id) => `m:${id}`).sort());
    expect(m.body.entities.every((e: { kind: string }) => e.kind === "item")).toBe(true);

    const other = await seedAccount(db());
    const otherSession = await sessionFor(db(), other);
    expect((await call("GET", "/api/library?unit=movie", { session: otherSession })).body.items).toEqual([]);
    expect((await shelfOf(movies.body.id, otherSession)).status).toBe(404);
    const stolen = await create("Stolen", defaultConfig({ unit: "movie", include: [movieIds[0]] }), otherSession);
    expect(stolen.status).toBe(422);
    expect(stolen.body.error).toBe("invalid_members");
    const frozenStolen = await create("Stolen", defaultConfig({ unit: "movie", membership: { mode: "frozen", bookIds: movieIds } }), otherSession);
    expect(frozenStolen.status).toBe(422);
    // A book id is not a movie id, even when the numbers match.
    const showPromote = await promote(owner, "show", [mv("10", "The Bear")]);
    const showId = showPromote.ids.get("10")!;
    expect((await create("Mixed", defaultConfig({ unit: "movie", include: [showId] }))).status).toBe(422);
  });

  it("returns unit and items in pile payloads and unit in summaries, leaving book payloads alone", async () => {
    await promote(owner, "movie", MOVIES);
    const book = await create("Books", defaultConfig());
    const watched = await create("Watched", defaultConfig({ unit: "movie", rule: rule({ field: "watchStatus", op: "any", values: ["watched"] }) }));
    const bp = await shelfOf(book.body.id);
    expect(bp.body.unit).toBe("book");
    expect("items" in bp.body).toBe(false);
    const mp = await shelfOf(watched.body.id);
    expect(mp.body.unit).toBe("movie");
    expect(mp.body.lists).toEqual([]);
    expect(mp.body.items.map((i: MediaItem) => i.title).sort()).toEqual(["Arrival", "Heat", "Paterson"]);
    expect(mp.body.entities.map((e: { name: string }) => e.name)).toEqual(["Arrival", "Heat", "Paterson"]);
    const list = await call("GET", "/api/shelves", { session });
    const byName = Object.fromEntries(list.body.shelves.map((s: { name: string }) => [s.name, s]));
    expect(byName.Books).toMatchObject({ unit: "book", importId: null, size: LIBRARY.length });
    expect(byName.Watched).toMatchObject({ unit: "movie", importId: null, size: 3 });
  });

  it("validates unit rules, grouping and seeds on create", async () => {
    await promote(owner, "movie", MOVIES);
    const bad = await create("Bad", defaultConfig({ unit: "movie", rule: rule({ field: "form", op: "in", values: ["novel"] }) }));
    expect(bad.status).toBe(422);
    expect(bad.body.error).toBe("invalid_rule");
    expect((await create("Bad", defaultConfig({ unit: "movie", rule: rule({ field: "watchStatus", op: "any", values: ["caughtUp"] }) }))).status).toBe(422);
    expect((await create("Bad", defaultConfig({ unit: "movie", grouping: { series: "group", seriesOverrides: {}, seriesChoice: {}, custom: [] } }))).status).toBe(422);
    expect((await create("Bad", defaultConfig({ rule: rule({ field: "watchStatus", op: "any", values: ["watched"] }) }))).status).toBe(422);
    const books = await create("Books", defaultConfig());
    const cross = await create("Cross", defaultConfig({ unit: "movie", seed: { kind: "shelf", shelfId: books.body.id, name: "Books" } }));
    expect(cross.status).toBe(422);
    expect(cross.body.error).toBe("invalid_seed");
    const movies = await create("Movies", defaultConfig({ unit: "movie" }));
    await judgeCurrent(movies.body.id);
    const copied = await create("Copy", defaultConfig({ unit: "movie", seed: { kind: "shelf", shelfId: movies.body.id, name: "Movies" } }));
    expect(copied.status).toBe(201);
    expect(Object.values((await shelfOf(copied.body.id)).body.seeds).some((v) => v != null)).toBe(true);
  });

  it("seeds from provider ratings normalized to 0–5", async () => {
    await promote(owner, "movie", MOVIES);
    const r = await create("Rated", defaultConfig({ unit: "movie", seed: { kind: "ratings" } }));
    const p = await shelfOf(r.body.id);
    const id = (await ids()).get("movie:1")!;
    expect(p.body.seeds[`m:${id}`]).toBeCloseTo(ratingPrior(4.5)!, 10);
    expect(p.body.seeds[`m:${(await ids()).get("movie:3")}`]).toBeNull();
  });

  it("keeps the unit and import immutable on edit", async () => {
    await promote(owner, "movie", MOVIES);
    const movies = await create("Movies", defaultConfig({ unit: "movie" }));
    const books = await create("Books", defaultConfig());
    const patch = async (id: string, config: ShelfConfig) => {
      const s = await shelfOf(id);
      return call("PATCH", `/api/shelves/${id}`, { session, body: { revision: s.body.shelf.revision, config } });
    };
    for (const config of [defaultConfig(), defaultConfig({ unit: "show" }), defaultConfig({ unit: "item", importId: randomUUID() })]) {
      const r = await patch(movies.body.id, config);
      expect(r.status).toBe(422);
      expect(r.body.error).toBe("immutable_unit");
    }
    expect((await patch(books.body.id, defaultConfig({ unit: "movie" }))).body.error).toBe("immutable_unit");
    expect((await patch(books.body.id, defaultConfig({ unit: "book" }))).status).toBe(200);
    expect((await patch(movies.body.id, defaultConfig({ unit: "movie", rule: rule({ field: "form", op: "in", values: [] }) }))).status).toBe(422);
    expect((await patch(movies.body.id, defaultConfig({ unit: "movie", include: [999_999] }))).body.error).toBe("invalid_members");
    const ok = await patch(movies.body.id, defaultConfig({ unit: "movie", rule: rule({ field: "watchStatus", op: "none", values: ["watched"] }) }));
    expect(ok.status).toBe(200);
    expect((await shelfOf(movies.body.id)).body.entities.map((e: { name: string }) => e.name)).toEqual(["Dune"]);
  });

  it("freezes membership and keeps keys and evidence stable through refresh, removal and return", async () => {
    await promote(owner, "movie", MOVIES);
    const frozen = await create("Frozen", defaultConfig({ unit: "movie", membership: { mode: "frozen", bookIds: [] } }));
    const live = await create("Live", defaultConfig({ unit: "movie", rule: rule({ field: "watchStatus", op: "any", values: ["watched"] }) }));
    const manual = await create("Manual", defaultConfig({ unit: "movie", rule: rule({ field: "watchStatus", op: "any", values: ["watchlist"] }), include: [(await ids()).get("movie:1")!], omit: [(await ids()).get("movie:3")!] }));
    expect((await shelfOf(manual.body.id)).body.entities.map((e: { name: string }) => e.name)).toEqual(["Arrival"]);

    const f0 = await shelfOf(frozen.body.id);
    expect(f0.body.shelf.config.membership.bookIds).toHaveLength(4);
    await judgeCurrent(live.body.id);
    const l0 = await shelfOf(live.body.id);
    const judged = l0.body.events[0].action as { a: string; b: string };

    // A refresh with an extra movie: the frozen pile doesn't grow, the live one keeps its keys.
    await promote(owner, "movie", [...MOVIES, mv("5", "Tár", { plays: 1 })]);
    const f1 = await shelfOf(frozen.body.id);
    expect(f1.body.entities.map((e: { key: string }) => e.key)).toEqual(f0.body.entities.map((e: { key: string }) => e.key));
    const l1 = await shelfOf(live.body.id);
    expect(l1.body.entities).toHaveLength(4);
    expect(l1.body.events).toEqual(l0.body.events);

    // Removing a judged movie suspends its key, keeps the evidence and marks the frozen member unavailable.
    const removedKey = judged.a;
    const removedId = Number(removedKey.slice(2));
    const keyOfExternal = [...(await ids()).entries()].find(([, v]) => v === removedId)![0].split(":")[1];
    await promote(owner, "movie", [...MOVIES, mv("5", "Tár", { plays: 1 })].filter((m) => m.externalKey !== keyOfExternal));
    const l2 = await shelfOf(live.body.id);
    expect(l2.body.entities.map((e: { key: string }) => e.key)).not.toContain(removedKey);
    expect(l2.body.suspended).toContain(removedKey);
    expect(l2.body.events).toEqual(l0.body.events);
    expect(l2.body.items.find((i: MediaItem) => i.id === removedId)).toMatchObject({ removed: true });
    const f2 = await shelfOf(frozen.body.id);
    expect(f2.body.unavailable).toEqual([removedId]);

    // It comes back under the same local id and key.
    await promote(owner, "movie", [...MOVIES, mv("5", "Tár", { plays: 1 })]);
    const l3 = await shelfOf(live.body.id);
    expect(l3.body.entities.map((e: { key: string }) => e.key)).toContain(removedKey);
    expect(l3.body.suspended).not.toContain(removedKey);
    expect(l3.body.events).toEqual(l0.body.events);
  });

  it("drops a saved round whose prompt shows a removed item", async () => {
    await promote(owner, "movie", MOVIES);
    const movies = await create("Movies", defaultConfig({ unit: "movie" }));
    const s = await shelfOf(movies.body.id);
    const prompt = s.body.round.prompt as { a: string; b: string };
    const gone = Number(prompt.a.slice(2));
    const ext = [...(await ids()).entries()].find(([, v]) => v === gone)![0].split(":")[1];
    await promote(owner, "movie", MOVIES.filter((m) => m.externalKey !== ext));
    expect((await db().query("SELECT 1 FROM rounds WHERE shelf_id = $1", [movies.body.id])).rows).toHaveLength(0);
    const after = await shelfOf(movies.body.id);
    expect([after.body.round.prompt.a, after.body.round.prompt.b]).not.toContain(prompt.a);
  });

  it("compares media items with the same actions as books", async () => {
    await promote(owner, "show", [mv("10", "The Bear"), mv("11", "Severance"), mv("12", "Andor")]);
    const shows = await create("Shows", defaultConfig({ unit: "show" }));
    expect((await judgeCurrent(shows.body.id)).status).toBe(200);
    const s = await shelfOf(shows.body.id);
    const key = s.body.entities[0].key;
    const tier = await call("POST", `/api/shelves/${shows.body.id}/actions`, { session, body: { actionId: randomUUID(), revision: s.body.shelf.revision, action: { t: "tier", keys: [key], tier: "S", before: null } } });
    expect(tier.status).toBe(200);
    const bad = await call("POST", `/api/shelves/${shows.body.id}/actions`, { session, body: { actionId: randomUUID(), revision: tier.body.revision, action: { t: "tier", keys: [keyOf(1)], tier: "S", before: null } } });
    expect(bad.status).toBe(422);
    expect(bad.body.message).toBe("Some of those items are not in this pile.");
  });

  it("refuses to publish non-book piles while book sharing still works", async () => {
    await promote(owner, "movie", MOVIES);
    const movies = await create("Movies", defaultConfig({ unit: "movie" }));
    const options = { title: "Mine", showQuestion: true, scope: { kind: "ranking" } };
    const preview = await call("POST", `/api/shelves/${movies.body.id}/share/preview`, { session, body: options });
    expect(preview.status).toBe(422);
    expect(preview.body.error).toBe("share_unsupported");
    const publish = await call("POST", `/api/shelves/${movies.body.id}/share`, { session, body: { options, digest: "x".repeat(64), confirmed: true } });
    expect(publish.status).toBe(422);
    expect((await db().query("SELECT 1 FROM shares WHERE shelf_id = $1", [movies.body.id])).rows).toHaveLength(0);
    const books = await create("Books", defaultConfig());
    expect((await call("POST", `/api/shelves/${books.body.id}/share/preview`, { session, body: options })).status).toBe(200);
  });
});
