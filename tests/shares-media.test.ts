import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { call, freshDb, seedAccount, sessionFor, testEnv } from "./support";
import { db } from "@/server/db";
import { sha256 } from "@/server/crypto";
import { coverId, publicSnapshot } from "@/server/shares";
import { promoteMedia, type MediaUpsert } from "@/server/library";
import { dispatch } from "@/server/routes";
import type { MediaDataInput, ScreenUnit } from "@/domain/media";
import { defaultConfig, type Unit } from "@/domain/types";

const IMG = "https://walter-r2.trakt.tv/images";
const WEBP = Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64");
const art = (kind: string, id: number) => `${IMG}/${kind}/${id}/posters/thumb/p.jpg.webp`;
const options = { title: "My picks", showQuestion: true, scope: { kind: "ranking" } };

// Everything personal a Trakt row carries: none of it may reach a public payload.
const personal = { plays: 7, rating: 9, ratedAt: "2024-03-04", firstWatched: "2023-01-02", lastWatched: "2024-02-03", watchlisted: true, watchlistedAt: "2024-05-06", genres: ["Drama"] };
const row = (key: string, title: string, data: Partial<MediaDataInput> = {}): MediaUpsert => ({ externalKey: key, data: { title, ...personal, ...data } });
const SHOW = { id: 10, name: "Severance" };

let session: string;
let owner: string;
let fetches: string[];
const promote = (unit: ScreenUnit, rows: MediaUpsert[]) => db().transaction((tx) => promoteMedia(tx, owner, "trakt", unit, rows));

beforeEach(async () => {
  testEnv();
  const database = await freshDb();
  owner = await seedAccount(database);
  session = await sessionFor(database, owner);
  fetches = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    fetches.push(String(input instanceof Request ? input.url : input));
    return new Response(WEBP, { status: 200, headers: { "content-type": "image/webp" } });
  });
  await promote("movie", [row("1", "Arrival", { releaseYear: 2016, artwork: art("movies", 1), subtitle: ["2016"] }), row("2", "Heat", { releaseYear: 1995, artwork: art("movies", 2) }), row("3", "Dune")]);
  await promote("show", [row("10", "Severance", { releaseYear: 2022, artwork: art("shows", 10), show: SHOW, subtitle: ["2022", "Apple TV+"] }), row("11", "Andor", { releaseYear: 2022, artwork: art("shows", 11), show: { id: 11, name: "Andor" } })]);
  await promote("season", [
    row("10:1", "Season 1", { show: SHOW, seasonNumber: 1, artwork: art("seasons", 101) }),
    row("10:0", "Specials", { show: SHOW, seasonNumber: 0 }), // no art of its own: falls back to the show's poster
  ]);
  await promote("episode", [row("1001", "Good News About Hell", { show: SHOW, seasonNumber: 1, episodeNumber: 1 }), row("1002", "Half Loop", { show: SHOW, seasonNumber: 1, episodeNumber: 2 })]);
});
afterEach(() => vi.unstubAllGlobals());

const mkShelf = async (unit: Unit) => {
  const r = await call("POST", "/api/shelves", { session, body: { name: `${unit} pile`, question: `Which ${unit} did you like more?`, config: defaultConfig({ unit, seed: { kind: "ratings" } }) } });
  expect(r.status).toBe(201);
  return r.body.id as string;
};
const importPile = async () => {
  const importId = randomUUID();
  const r = await call("POST", "/api/imports", {
    session,
    body: { importId, name: "Albums", question: "Which do you prefer?", rows: [{ name: "Blue", subtitle: "Joni Mitchell", imageUrl: "https://img.example.com/blue.jpg" }, { name: "Kid A", subtitle: "Radiohead", imageUrl: "https://img.example.com/kida.jpg" }, { name: "Pet Sounds", subtitle: "", imageUrl: "" }] },
  });
  expect(r.status).toBeLessThan(300);
  return r.body.id as string;
};
const preview = (shelf: string, opts: Record<string, unknown> = options, s = session) => call("POST", `/api/shelves/${shelf}/share/preview`, { session: s, body: opts });
const publish = async (shelf: string, opts: Record<string, unknown> = options, extra: Record<string, unknown> = {}) => {
  const p = await preview(shelf, opts);
  expect(p.status).toBe(200);
  const r = await call("POST", `/api/shelves/${shelf}/share`, { session, body: { options: opts, digest: p.body.digest, confirmed: true, ...extra } });
  expect(r.status).toBe(200);
  return { ...r.body, token: (r.body.url as string | null)?.split("/share/")[1] as string, preview: p.body };
};
/** GET /api/share/:token/artwork/:entry, signed out. */
const poster = (token: string, entry: string) => dispatch(new Request(`http://localhost:3000/api/share/${token}/artwork/${entry}`), ["share", token, "artwork", entry]);
const keysOf = (entries: object[]) => [...new Set(entries.map((e) => Object.keys(e).sort().join(",")))];
const sorted = (csv: string) => csv.split(",").sort().join(",");
const forbidden = () => ["plays", "rating", "ratedAt", "firstWatched", "lastWatched", "watchlist", "genres", "Drama", "Apple TV+", "2024", "2023", "username", "account", owner, "walter-r2", "trakt.tv", "http", "bookIds", "externalKey", "external_key"];
const noLeaks = (payload: unknown, except: string[] = []) => {
  const text = JSON.stringify(payload);
  for (const f of forbidden().filter((x) => !except.includes(x))) expect(text).not.toContain(f);
};

describe("payload allowlist per unit", () => {
  const cases: [Unit, string, string[]][] = [
    ["movie", "rank,tier,title,year,poster", ["Arrival", "Heat", "Dune"]],
    ["show", "rank,tier,title,year,poster", ["Severance", "Andor"]],
    ["season", "rank,tier,title,show,season,poster", ["Season 1", "Specials"]],
    ["episode", "rank,tier,title,show,season,episode,poster", ["Good News About Hell", "Half Loop"]],
  ];
  for (const [unit, keys, titles] of cases) {
    it(`${unit}: exact keys, nothing personal, preview equals the published page`, async () => {
      const shelf = await mkShelf(unit);
      const p = await preview(shelf);
      expect(p.status).toBe(200);
      const { payload } = p.body;
      expect(Object.keys(payload).sort()).toEqual(["entries", "publishedAt", "question", "scope", "title", "unit"]);
      expect(payload.unit).toBe(unit);
      expect(payload.question).toBe(`Which ${unit} did you like more?`);
      expect(keysOf(payload.entries)).toEqual([sorted(keys)]);
      expect(payload.entries.map((e: { title: string }) => e.title).sort()).toEqual([...titles].sort());
      expect(payload.entries.map((e: { rank: number }) => e.rank)).toEqual(payload.entries.map((_: unknown, i: number) => i + 1));
      for (const e of payload.entries) if (e.poster) expect(Object.keys(e.poster)).toEqual(["imageId"]);
      noLeaks(payload);
      expect(Object.keys(p.body).sort()).toEqual(["current", "digest", "enabled", "omitted", "payload", "previewArt", "revision"]);
      expect(JSON.stringify(p.body)).not.toContain("walter-r2");

      const pub = await publish(shelf);
      const live = await publicSnapshot(pub.token);
      expect({ ...live, publishedAt: null }).toEqual({ ...payload, publishedAt: null });
    });
  }

  it("movie and show give year; season and episode give show name and numbers", async () => {
    const movie = (await preview(await mkShelf("movie"))).body.payload.entries.find((e: { title: string }) => e.title === "Arrival");
    expect(movie).toMatchObject({ year: 2016, rank: expect.any(Number), tier: null });
    const ep = (await preview(await mkShelf("episode"))).body.payload.entries.find((e: { title: string }) => e.title === "Half Loop");
    expect(ep).toMatchObject({ show: "Severance", season: 1, episode: 2 });
    const specials = (await preview(await mkShelf("season"))).body.payload.entries.find((e: { title: string }) => e.title === "Specials");
    expect(specials).toMatchObject({ show: "Severance", season: 0 });
  });

  it("item: title and subtitle only, imported images stay private", async () => {
    const shelf = await importPile();
    const s = await call("GET", `/api/shelves/${shelf}`, { session });
    const placed = await call("POST", `/api/shelves/${shelf}/actions`, { session, body: { actionId: randomUUID(), revision: s.body.shelf.revision, action: { t: "tier", keys: s.body.entities.map((e: { key: string }) => e.key), tier: "A", before: null } } });
    expect(placed.status).toBe(200);
    const p = await preview(shelf);
    expect(p.status).toBe(200);
    expect(Object.keys(p.body.payload).sort()).toEqual(["entries", "publishedAt", "question", "scope", "title", "unit"]);
    expect(p.body.payload.unit).toBe("item");
    expect(keysOf(p.body.payload.entries)).toEqual(["rank,subtitle,tier,title"]);
    expect(p.body.payload.entries.map((e: { title: string; subtitle: string[] }) => [e.title, e.subtitle]).sort()).toEqual([["Blue", ["Joni Mitchell"]], ["Kid A", ["Radiohead"]], ["Pet Sounds", []]]);
    expect(JSON.stringify(p.body)).not.toContain("img.example.com");
    expect(p.body.previewArt).toEqual({});
    const pub = await publish(shelf);
    expect(JSON.stringify(await publicSnapshot(pub.token))).not.toContain("img.example.com");
    expect((await db().query("SELECT artwork FROM shares WHERE shelf_id = $1", [shelf])).rows[0]).toEqual({ artwork: null });
  });

  it("supports top N and tier boards, and ignores the Hardcover privacy option", async () => {
    const shelf = await mkShelf("movie");
    const top = await preview(shelf, { ...options, scope: { kind: "top", n: 2 } });
    expect(top.body.payload.entries).toHaveLength(2);
    expect(top.body.payload.scope).toEqual({ kind: "top", n: 2 });
    const all = await preview(shelf, { ...options, includeNonPublic: true });
    const none = await preview(shelf, options);
    expect(all.body.payload.entries).toEqual(none.body.payload.entries);
    expect(none.body.omitted.nonPublic).toBe(0);

    const s = await call("GET", `/api/shelves/${shelf}`, { session });
    const key = s.body.entities.find((e: { name: string }) => e.name === "Heat").key;
    const tiered = await call("POST", `/api/shelves/${shelf}/actions`, { session, body: { actionId: randomUUID(), revision: s.body.shelf.revision, action: { t: "tier", keys: [key], tier: "S", before: null } } });
    expect(tiered.status).toBe(200);
    const tiers = await preview(shelf, { ...options, scope: { kind: "tiers" } });
    expect(tiers.body.payload.entries).toMatchObject([{ rank: null, tier: "S", title: "Heat", year: 1995 }]);
    expect(keysOf(tiers.body.payload.entries)).toEqual([sorted("rank,tier,title,year,poster")]);
  });
});

describe("publishing, replacing and revoking", () => {
  it("revoking and replacing 404 the old link and its posters", async () => {
    const shelf = await mkShelf("movie");
    const first = await publish(shelf);
    const entry = (await publicSnapshot(first.token))!.entries.find((e) => "poster" in e && e.poster)!;
    const id = (entry as { poster: { imageId: string } }).poster.imageId;
    expect((await poster(first.token, id)).status).toBe(200);

    const second = await publish(shelf, options, { replaceLink: true });
    expect(second.token).not.toBe(first.token);
    expect(await publicSnapshot(first.token)).toBeNull();
    expect((await poster(first.token, id)).status).toBe(404);
    expect((await poster(second.token, id)).status).toBe(200);

    expect((await call("DELETE", `/api/shelves/${shelf}/share`, { session })).status).toBe(200);
    expect(await publicSnapshot(second.token)).toBeNull();
    expect((await poster(second.token, id)).status).toBe(404);
    expect((await db().query("SELECT 1 FROM shares")).rows).toHaveLength(0);
  });

  it("updating keeps the link and refreshes the snapshot and its poster record", async () => {
    const shelf = await mkShelf("show");
    const first = await publish(shelf);
    const again = await publish(shelf, { ...options, title: "Renamed", scope: { kind: "top", n: 1 } });
    expect(again.url).toBeNull();
    const live = (await publicSnapshot(first.token))!;
    expect(live.title).toBe("Renamed");
    expect(live.entries).toHaveLength(1);
    const { rows } = await db().query<{ artwork: Record<string, string> }>("SELECT artwork FROM shares WHERE shelf_id = $1", [shelf]);
    expect(Object.keys(rows[0].artwork)).toHaveLength(1);
  });

  it("rejects a stale preview digest and another account's pile", async () => {
    const shelf = await mkShelf("movie");
    const bad = await call("POST", `/api/shelves/${shelf}/share`, { session, body: { options, digest: "d".repeat(64), confirmed: true } });
    expect(bad.status).toBe(409);
    const other = await sessionFor(db(), await seedAccount(db()));
    expect((await preview(shelf, options, other)).status).toBe(404);
  });

  it("changes the digest when the poster changes", async () => {
    const shelf = await mkShelf("movie");
    const a = await preview(shelf);
    await promote("movie", [row("1", "Arrival", { releaseYear: 2016, artwork: art("movies", 99) })]);
    const b = await preview(shelf);
    expect(b.body.digest).not.toBe(a.body.digest);
  });
});

describe("GET /api/share/:token/artwork/:entry", () => {
  const imageIdOf = (payload: { entries: unknown[] }, title: string) => (payload.entries.find((e) => (e as { title: string }).title === title) as { poster: { imageId: string } | null }).poster?.imageId ?? "";

  it("serves a poster of the snapshot, publicly and cacheably, fetching once under the validation", async () => {
    const shelf = await mkShelf("movie");
    const pub = await publish(shelf);
    const id = imageIdOf(pub.preview.payload, "Arrival");
    expect(id).toBe(coverId(art("movies", 1)));
    expect(pub.preview.previewArt[id]).toMatch(/^\/api\/artwork\/\d+$/);
    const res = await poster(pub.token, id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await res.arrayBuffer()).equals(WEBP)).toBe(true);
    expect(fetches).toEqual([art("movies", 1)]);
    expect((await poster(pub.token, id)).status).toBe(200);
    expect(fetches).toHaveLength(1); // from the shared artwork_cache
    expect((await db().query("SELECT 1 FROM artwork_cache")).rows).toHaveLength(1);
  });

  it("serves the show poster for a special season that has none of its own", async () => {
    const shelf = await mkShelf("season");
    const pub = await publish(shelf);
    const id = imageIdOf(pub.preview.payload, "Specials");
    expect(id).toBe(coverId(art("shows", 10)));
    expect((await poster(pub.token, id)).status).toBe(200);
    expect(fetches).toEqual([art("shows", 10)]);
  });

  it("404s for entries outside the snapshot, other tokens, revoked links, blocked posters and anything else", async () => {
    const shelf = await mkShelf("movie");
    const pub = await publish(shelf, { ...options, scope: { kind: "top", n: 1 } });
    const inSnapshot = (pub.preview.payload.entries[0] as { poster: { imageId: string } }).poster.imageId;
    const outside = [coverId(art("movies", 1)), coverId(art("movies", 2))].find((x) => x !== inSnapshot)!;
    expect((await poster(pub.token, inSnapshot)).status).toBe(200);
    const before = fetches.length;
    expect((await poster(pub.token, outside)).status).toBe(404); // owned art, but not in this share
    expect((await poster(pub.token, coverId(art("movies", 424242)))).status).toBe(404);

    // Another share's token cannot serve this share's poster, and vice versa.
    const showShelf = await mkShelf("show");
    const other = await publish(showShelf);
    expect((await poster(other.token, inSnapshot)).status).toBe(404);
    expect((await poster(randomUUID().replace(/-/g, "").repeat(2), inSnapshot)).status).toBe(404);

    // Never a URL from the request: ids are fixed-width opaque strings and nothing is fetched for them.
    for (const bad of [encodeURIComponent(art("movies", 1)), "..%2F..%2Fx", "x", "", `${inSnapshot}.webp`, "a".repeat(33)]) expect((await poster(pub.token, bad)).status).toBe(404);
    expect((await dispatch(new Request(`http://localhost:3000/api/share/${pub.token}/artwork/${outside}?url=${encodeURIComponent(art("movies", 2))}`), ["share", pub.token, "artwork", outside])).status).toBe(404);
    expect(fetches).toHaveLength(before);

    // Blocked URL: gone from the page and from the route.
    await db().query("INSERT INTO cover_blocks(image_id) VALUES ($1)", [inSnapshot]);
    expect((await poster(pub.token, inSnapshot)).status).toBe(404);
    const live = (await publicSnapshot(pub.token))!;
    expect(live.entries[0]).toMatchObject({ poster: null });
    expect(live.entries[0].title).toBe(pub.preview.payload.entries[0].title);

    // Revoked.
    await db().query("DELETE FROM shares WHERE shelf_id = $1", [shelf]);
    expect((await poster(pub.token, inSnapshot)).status).toBe(404);
  });

  it("matches block-cover's id: sha256 of cover:<url>, first 32 characters", () => {
    expect(coverId(art("movies", 1))).toBe(sha256(`cover:${art("movies", 1)}`).slice(0, 32));
  });

  it("never serves what the stored record does not list, even for a forged payload entry", async () => {
    const shelf = await mkShelf("movie");
    const pub = await publish(shelf);
    const forged = coverId("https://evil.example/images/x.webp");
    const p = pub.preview.payload;
    await db().query("UPDATE shares SET payload = $2 WHERE shelf_id = $1", [shelf, JSON.stringify({ ...p, entries: [{ ...p.entries[0], poster: { imageId: forged } }] })]);
    expect((await poster(pub.token, forged)).status).toBe(404);
    expect(fetches).toHaveLength(0);
  });
});
