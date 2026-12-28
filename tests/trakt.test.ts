import { beforeEach, describe, expect, it, vi } from "vitest";
import { call, freshDb, loginCallback, seedAccount, sessionFor, startLogin, stubTrakt, testEnv, TRAKT_CLIENT, type TraktStub } from "./support";
import { db, type Database } from "@/server/db";
import { getConfig } from "@/server/config";
import { traktSyncPage } from "@/server/trakt-sync";
import { ARTWORK_MAX_BYTES, isWebp, serveArtwork } from "@/server/artwork";
import { artworkAllowed } from "@/server/trakt-images";
import { absoluteImageUrl, normalizeTrakt } from "@/domain/trakt";
import { hasWatchStatus, mediaTitle, type MediaItem } from "@/domain/media";

// ---------------------------------------------------------------------------
// Fixtures and a read-only Trakt API stub (on top of the auth stub from support)
// ---------------------------------------------------------------------------

const API = "https://api.trakt.tv";
const IMG = "https://walter-r2.trakt.tv/images";
const WEBP = Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64");
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);

const poster = (kind: string, id: number) => ({ poster: [`walter-r2.trakt.tv/images/${kind}/${id}/posters/thumb/p.jpg.webp`], fanart: [] });
const movie = (id: number, title: string, extra: Record<string, unknown> = {}) => ({ title, year: 2000 + (id % 20), ids: { trakt: id, slug: `m-${id}` }, genres: ["science-fiction"], images: poster("movies", id), ...extra });
const show = (id: number, title: string) => ({ title, year: 2015, network: "HBO", ids: { trakt: id, slug: `s-${id}` }, genres: ["drama"], images: poster("shows", id) });
const episode = (showId: number, season: number, n: number, title: string | null = `Ep ${n}`) => ({ season, number: n, title, ids: { trakt: showId * 1000 + season * 100 + n } });

let hid = 1;
const watchMovie = (m: ReturnType<typeof movie>, day = 1) => ({ id: hid++, watched_at: `2024-01-${String(day).padStart(2, "0")}T10:00:00.000Z`, action: "watch", type: "movie", movie: m });
const watchEpisode = (s: ReturnType<typeof show>, season: number, n: number, day = 1) => ({
  id: hid++,
  watched_at: `2024-02-${String(day).padStart(2, "0")}T10:00:00.000Z`,
  action: "watch",
  type: "episode",
  episode: episode(Number(s.ids.trakt), season, n),
  show: s,
});

type Data = {
  historyMovies: unknown[];
  historyEpisodes: unknown[];
  ratings: unknown[];
  watchlist: Record<"movies" | "shows" | "seasons" | "episodes", unknown[]>;
  seasons: Record<number, unknown[] | "404">;
};

const SEV = show(10, "Severance");
const FLEA = show(20, "Fleabag");
const LIST_ONLY = show(30, "Watchlist Show");

function baseData(): Data {
  hid = 1;
  const movies = Array.from({ length: 12 }, (_, i) => movie(i + 1, `Movie ${i + 1}`));
  return {
    // 13 plays: movie 1 twice.
    historyMovies: [watchMovie(movies[0], 1), watchMovie(movies[0], 9), ...movies.slice(1, 12).map((m, i) => watchMovie(m, i + 2))],
    historyEpisodes: [
      // Severance: all of season 1 (3 aired), 1 of season 2 (2 aired) and a special.
      ...[1, 2, 3].map((n) => watchEpisode(SEV, 1, n, n)),
      watchEpisode(SEV, 1, 1, 20), // a rewatch
      watchEpisode(SEV, 2, 1, 21),
      watchEpisode(SEV, 0, 1, 22),
      // Fleabag: one episode; its seasons endpoint has unknown counts.
      watchEpisode(FLEA, 1, 1, 23),
    ],
    ratings: [
      { rated_at: "2024-03-01T00:00:00.000Z", rating: 9, type: "movie", movie: movies[0] },
      { rated_at: "2024-03-02T00:00:00.000Z", rating: 7, type: "movie", movie: movie(500, "Only Rated") },
      { rated_at: "2024-03-03T00:00:00.000Z", rating: 8, type: "show", show: SEV },
      { rated_at: "2024-03-04T00:00:00.000Z", rating: 6, type: "season", season: { number: 3, ids: { trakt: 1003 } }, show: SEV },
      { rated_at: "2024-03-05T00:00:00.000Z", rating: 10, type: "episode", episode: episode(10, 1, 2), show: SEV },
    ],
    watchlist: {
      movies: [{ rank: 1, id: 1, listed_at: "2024-04-01T00:00:00.000Z", type: "movie", movie: movie(600, "Only Listed") }],
      shows: [{ rank: 1, id: 2, listed_at: "2024-04-02T00:00:00.000Z", type: "show", show: LIST_ONLY }],
      seasons: [{ rank: 1, id: 3, listed_at: "2024-04-03T00:00:00.000Z", type: "season", season: { number: 2, ids: { trakt: 2002 } }, show: FLEA }],
      episodes: [{ rank: 1, id: 4, listed_at: "2024-04-04T00:00:00.000Z", type: "episode", episode: episode(20, 2, 3), show: FLEA }],
    },
    seasons: {
      10: [
        { number: 0, ids: { trakt: 1000 }, title: "Specials", aired_episodes: 4, episode_count: 4 },
        { number: 1, ids: { trakt: 1001 }, title: "Season 1", aired_episodes: 3, episode_count: 3 },
        { number: 2, ids: { trakt: 1002 }, title: "Season 2", aired_episodes: 2, episode_count: 5 },
      ],
      20: [
        { number: 1, ids: { trakt: 2001 }, title: "Season 1", episode_count: 6 },
        { number: 2, ids: { trakt: 2002 }, title: "Season 2", aired_episodes: 6, episode_count: 6 },
      ],
    },
  };
}

type ApiReq = { method: string; url: string; headers: Record<string, string>; redirect?: string };
type Failure = { match: RegExp; status: number; headers?: Record<string, string>; times?: number };

type ApiStub = {
  data: Data;
  pageSize: number;
  /** Send X-Pagination headers. */
  headers: boolean;
  /** Ignore `page` (a broken server that repeats page 1). */
  repeat: boolean;
  failures: Failure[];
  requests: ApiReq[];
  images: Map<string, { status: number; body: Buffer; headers?: Record<string, string> }>;
  imageRequests: ApiReq[];
  /** Hold the next API response until released (for concurrency tests). */
  gate: Promise<void> | null;
};

function stubApi(partial: Partial<ApiStub> = {}): ApiStub {
  const s: ApiStub = { data: baseData(), pageSize: 5, headers: true, repeat: false, failures: [], requests: [], images: new Map(), imageRequests: [], gate: null, ...partial };
  const inner = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const req: ApiReq = { method: (init?.method ?? "GET").toUpperCase(), url, headers: Object.fromEntries(new Headers(init?.headers).entries()), redirect: init?.redirect };
    if (url.startsWith(`${IMG}/`) || url.startsWith("https://walter-r2.trakt.tv/")) {
      s.imageRequests.push(req);
      const img = s.images.get(url) ?? { status: 200, body: WEBP };
      return new Response(new Uint8Array(img.body), { status: img.status, headers: { "content-type": "image/webp", ...img.headers } });
    }
    if (!url.startsWith(`${API}/`) || url === `${API}/users/settings`) return inner(input, init);
    s.requests.push(req);
    if (s.gate) await s.gate;
    const u = new URL(url);
    const f = s.failures.find((x) => x.match.test(u.pathname));
    if (f) {
      if (!f.times || --f.times <= 0) s.failures.splice(s.failures.indexOf(f), 1);
      return new Response("{}", { status: f.status, headers: f.headers });
    }
    if (req.method !== "GET") return new Response("{}", { status: 405 });
    const json = (body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", ...headers } });
    const paged = (rows: unknown[]) => {
      const page = s.repeat ? 1 : Number(u.searchParams.get("page") ?? 1);
      const size = s.pageSize;
      const count = Math.max(1, Math.ceil(rows.length / size));
      const headers: Record<string, string> = s.headers ? { "x-pagination-page": String(page), "x-pagination-limit": String(size), "x-pagination-page-count": String(count), "x-pagination-item-count": String(rows.length) } : {};
      return json(rows.slice((page - 1) * size, page * size), headers);
    };
    const p = u.pathname;
    if (p === "/users/me/history/movies") return paged(s.data.historyMovies);
    if (p === "/users/me/history/episodes") return paged(s.data.historyEpisodes);
    if (p === "/users/me/ratings") return paged(s.data.ratings);
    const wl = /^\/sync\/watchlist\/(movies|shows|seasons|episodes)\/rank\/asc$/.exec(p);
    if (wl) return paged(s.data.watchlist[wl[1] as keyof Data["watchlist"]]);
    const se = /^\/shows\/(\d+)\/seasons$/.exec(p);
    if (se) {
      const v = s.data.seasons[Number(se[1])];
      return v === undefined || v === "404" ? new Response("{}", { status: 404 }) : json(v);
    }
    return new Response("{}", { status: 404 });
  });
  return s;
}

// ---------------------------------------------------------------------------

let database: Database;
let auth: TraktStub;
let api: ApiStub;
let session: string;
let owner: string;

async function traktSignIn() {
  const { state, binding } = await startLogin("trakt");
  const r = await loginCallback({ code: "c", state }, binding, { provider: "trakt" });
  if (r.status !== 303 || !r.session) throw new Error(`Trakt sign-in failed: ${r.location}`);
  const { rows } = await db().query<{ account_id: string }>("SELECT account_id FROM trakt_connections WHERE subject = $1", [auth.user.uuid]);
  return { session: r.session, owner: rows[0].account_id };
}

beforeEach(async () => {
  vi.unstubAllGlobals();
  testEnv({ trakt: true });
  database = await freshDb();
  auth = stubTrakt();
  ({ session, owner } = await traktSignIn());
  api = stubApi();
});

const sync = (action: "start" | "continue", s = session) => call("POST", "/api/sync/trakt", { session: s, body: { action } });

async function runToEnd(action: "start" | "continue" = "start") {
  let r = await sync(action);
  for (let i = 0; i < 200 && r.status === 200 && !r.body.done && !r.body.run?.retry_at; i++) r = await sync("continue");
  return r;
}

const pastRetry = () => db().query("UPDATE trakt_runs SET retry_at = now() - interval '1 minute' WHERE account_id = $1 AND retry_at IS NOT NULL", [owner]);

async function items(unit: "movie" | "show" | "season" | "episode", s = session): Promise<MediaItem[]> {
  const r = await call("GET", `/api/library?unit=${unit}&limit=2000`, { session: s });
  expect(r.status).toBe(200);
  return r.body.items;
}
/** GET /api/artwork/:id (binary, so not through `call`). */
async function artwork(id: number | string, s = session): Promise<Response> {
  const { dispatch } = await import("@/server/routes");
  return dispatch(new Request(`http://localhost:3000/api/artwork/${id}`, { headers: { cookie: `bs_session=${s}` } }), ["artwork", String(id)]);
}
const byTitle = (list: MediaItem[], t: string) => list.find((x) => mediaTitle(x) === t || x.title === t)!;
const requestsTo = (path: string) => api.requests.filter((r) => new URL(r.url).pathname === path);

// ---------------------------------------------------------------------------

describe("Trakt sync", () => {
  it("syncs history, ratings and every watchlist into movies, shows, seasons and episodes", async () => {
    const r = await runToEnd();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ done: true, run: { phase: "done" } });
    expect(r.body.lastSyncedAt).toBeTruthy();

    const movies = await items("movie");
    expect(movies).toHaveLength(14); // 12 watched + rated-only + watchlist-only
    const m1 = byTitle(movies, "Movie 1");
    expect(m1).toMatchObject({ source: "trakt", unit: "movie", plays: 2, rating: 9, ratingMax: 10, releaseYear: 2001, genres: ["Science Fiction"], removed: false });
    expect(m1.firstWatched!.slice(0, 10)).toBe("2024-01-01");
    expect(m1.lastWatched!.slice(0, 10)).toBe("2024-01-09");
    // Provider art reaches the browser only as the owner-only artwork route.
    expect(m1.image?.url).toBe(`/api/artwork/${m1.id}`);
    expect(JSON.stringify(movies)).not.toContain("walter-r2");

    const me = await call("GET", "/api/me", { session });
    expect(me.body.connections.trakt.lastSyncedAt).toBeTruthy();
  });

  it("follows pagination headers: exactly the advertised pages", async () => {
    await runToEnd();
    // 13 movie plays in pages of 5 -> 3 pages; 7 episode plays -> 2 pages; 5 ratings -> 1 page.
    expect(requestsTo("/users/me/history/movies").map((r) => new URL(r.url).searchParams.get("page"))).toEqual(["1", "2", "3"]);
    expect(requestsTo("/users/me/history/episodes")).toHaveLength(2);
    expect(requestsTo("/users/me/ratings")).toHaveLength(1);
    for (const t of ["movies", "shows", "seasons", "episodes"]) expect(requestsTo(`/sync/watchlist/${t}/rank/asc`)).toHaveLength(1);
    const q = new URL(requestsTo("/users/me/history/movies")[0].url).searchParams;
    expect(q.get("limit")).toBe("100");
    expect(q.get("extended")).toContain("full");
  });

  it("without headers, stops at the first empty page", async () => {
    api.headers = false;
    const r = await runToEnd();
    expect(r.body.run.phase).toBe("done");
    expect(requestsTo("/users/me/history/movies").map((x) => new URL(x.url).searchParams.get("page"))).toEqual(["1", "2", "3", "4"]);
    expect(await items("movie")).toHaveLength(14);
  });

  it("detects a server repeating the same page instead of looping", async () => {
    api.headers = false;
    api.repeat = true;
    const r = await runToEnd();
    expect(r.body.run.phase).toBe("done");
    expect(requestsTo("/users/me/history/movies")).toHaveLength(2);
    // Only the first page's titles; the repeat was not staged twice.
    const movies = (await items("movie")).filter((m) => m.plays > 0);
    expect(movies.map((m) => m.title).sort()).toEqual(["Movie 1", "Movie 2", "Movie 3", "Movie 4"]);
    expect(byTitle(movies, "Movie 1").plays).toBe(2);
  });

  it("deduplicates history by history id across pages", async () => {
    const first = api.data.historyMovies[0];
    api.data.historyMovies.splice(6, 0, first, first); // the same play shows up again on a later page
    await runToEnd();
    expect(byTitle(await items("movie"), "Movie 1").plays).toBe(2);
  });

  it("keeps partial shows partial, specials separate and unknown totals unknown", async () => {
    await runToEnd();
    const shows = await items("show");
    const sev = byTitle(shows, "Severance");
    // 6 plays incl. a rewatch and a special; regular watched episodes: S1E1-3 and S2E1; aired regular 3 + 2.
    expect(sev).toMatchObject({ plays: 6, watchedRegular: 4, airedRegular: 5, rating: 8, show: { id: 10, name: "Severance" } });
    expect(hasWatchStatus(sev, "inProgress")).toBe(true);
    expect(hasWatchStatus(sev, "caughtUp")).toBe(false);

    const seasons = await items("season");
    const s1 = byTitle(seasons, "Severance · Season 1");
    expect(s1).toMatchObject({ seasonNumber: 1, plays: 4, watchedRegular: 3, airedRegular: 3 });
    expect(hasWatchStatus(s1, "caughtUp")).toBe(true);
    const s2 = byTitle(seasons, "Severance · Season 2");
    expect(s2).toMatchObject({ watchedRegular: 1, airedRegular: 2 });
    expect(hasWatchStatus(s2, "inProgress")).toBe(true);
    const specials = byTitle(seasons, "Severance · Specials");
    expect(specials).toMatchObject({ seasonNumber: 0, plays: 1, airedRegular: null, watchedRegular: null });
    expect(hasWatchStatus(specials, "caughtUp")).toBe(false);
    // A rated season with no plays exists, with no invented episodes beneath it.
    expect(byTitle(seasons, "Severance · Season 3")).toMatchObject({ plays: 0, rating: 6 });

    // Fleabag's season counts are unknown: never treated as complete or in progress.
    const flea = byTitle(shows, "Fleabag");
    expect(flea).toMatchObject({ plays: 1, watchedRegular: 1, airedRegular: null });
    expect(hasWatchStatus(flea, "caughtUp")).toBe(false);
    expect(hasWatchStatus(flea, "inProgress")).toBe(false);
    expect(byTitle(seasons, "Fleabag · Season 1")).toMatchObject({ airedRegular: null, watchedRegular: 1 });

    const episodes = await items("episode");
    // Watched (5 distinct Severance + 1 Fleabag), plus rated S1E2 (already watched) and a watchlisted Fleabag episode.
    expect(episodes).toHaveLength(7);
    const e = byTitle(episodes, "Severance · S01E02 · Ep 2");
    expect(e).toMatchObject({ plays: 1, rating: 10, seasonNumber: 1, episodeNumber: 2, show: { id: 10, name: "Severance" } });
    expect(byTitle(episodes, "Severance · S00E01 · Ep 1")).toMatchObject({ seasonNumber: 0 });
    // Seasons and episodes fall back to the show's poster.
    expect(e.image?.url).toBe(`/api/artwork/${e.id}`);
  });

  it("imports watchlist-only and ratings-only titles without inventing plays", async () => {
    await runToEnd();
    const movies = await items("movie");
    expect(byTitle(movies, "Only Rated")).toMatchObject({ plays: 0, rating: 7, watchlisted: false, firstWatched: null });
    expect(byTitle(movies, "Only Listed")).toMatchObject({ plays: 0, rating: null, watchlisted: true });
    const listed = byTitle(await items("show"), "Watchlist Show");
    expect(listed).toMatchObject({ plays: 0, watchlisted: true, airedRegular: null, watchedRegular: 0 });
    expect(hasWatchStatus(listed, "watched")).toBe(false);
    expect(byTitle(await items("season"), "Fleabag · Season 2")).toMatchObject({ watchlisted: true, plays: 0 });
    expect(byTitle(await items("episode"), "Fleabag · S02E03 · Ep 3")).toMatchObject({ watchlisted: true, plays: 0 });
    // Season counts are fetched only for shows with recorded plays.
    expect(api.requests.filter((r) => /\/shows\/\d+\/seasons/.test(r.url)).map((r) => new URL(r.url).pathname).sort()).toEqual(["/shows/10/seasons", "/shows/20/seasons"]);
  });

  it("waits out a 429 Retry-After and resumes where it stopped", async () => {
    api.failures.push({ match: /history\/episodes/, status: 429, headers: { "retry-after": "7" } });
    const r = await runToEnd();
    expect(r.body.done).toBe(false);
    expect(r.body.run.phase).toBe("history_episodes");
    const wait = Date.parse(r.body.run.retry_at) - Date.now();
    expect(wait).toBeGreaterThan(4000);
    expect(wait).toBeLessThan(9000);
    // Before the retry time nothing is requested.
    const before = api.requests.length;
    const early = await sync("continue");
    expect(early.body.done).toBe(false);
    expect(api.requests.length).toBe(before);
    await pastRetry();
    const done = await runToEnd("continue");
    expect(done.body.run.phase).toBe("done");
    expect(requestsTo("/users/me/history/movies")).toHaveLength(3); // earlier pages were not refetched
    expect(await items("episode")).toHaveLength(7);
  });

  it("refreshes once on 401, then marks only Trakt for reconnection", async () => {
    api.failures.push({ match: /history\/movies/, status: 401 });
    const ok = await runToEnd();
    expect(ok.body.run.phase).toBe("done");
    expect(auth.refreshes).toBe(1);

    api.failures.push({ match: /history\/movies/, status: 401, times: 2 });
    const r = await sync("start");
    expect(r.status).toBe(401);
    expect(r.body.error).toBe("trakt_reconnect");
    expect(auth.refreshes).toBe(2);
    const { rows } = await db().query<{ grant_lost: boolean; grant_sealed: string | null }>("SELECT grant_lost, grant_sealed FROM trakt_connections WHERE account_id = $1", [owner]);
    expect(rows[0]).toMatchObject({ grant_lost: true, grant_sealed: null });
    const me = await call("GET", "/api/me", { session });
    expect(me.body.connections.trakt.state).toBe("reconnect");
    const status = await call("GET", "/api/sync/trakt", { session });
    expect(status.body).toMatchObject({ done: true, run: { phase: "failed", error: "reconnect" } });
    // The last complete snapshot is untouched.
    expect(await items("movie")).toHaveLength(14);
    // No further sync attempts reach Trakt until reconnecting.
    const n = api.requests.length;
    expect((await sync("start")).status).toBe(401);
    expect(api.requests.length).toBe(n);
  });

  it("handles concurrent page calls without double-advancing", async () => {
    await sync("start"); // page 1 of movie history
    let release!: () => void;
    api.gate = new Promise<void>((r) => (release = r));
    const both = Promise.all([traktSyncPage(owner), traktSyncPage(owner)]);
    await new Promise((r) => setTimeout(r, 50));
    api.gate = null;
    release();
    const [a, b] = await both;
    expect(a.run?.phase).toBe("history_movies");
    expect(b.run?.phase).toBe("history_movies");
    const { rows } = await db().query<{ page: number; version: number }>("SELECT page, version FROM trakt_runs WHERE account_id = $1", [owner]);
    expect(rows[0].page).toBe(3); // advanced once, not twice
    const r = await runToEnd("continue");
    expect(r.body.run.phase).toBe("done");
    expect(byTitle(await items("movie"), "Movie 1").plays).toBe(2);
  });

  it("never promotes a partial run: a failure keeps the last complete snapshot", async () => {
    await runToEnd();
    const before = await items("movie");
    const { rows: rev } = await db().query<{ library_revision: number }>("SELECT library_revision FROM accounts WHERE id = $1", [owner]);

    api.data.historyMovies = api.data.historyMovies.slice(0, 2); // only Movie 1 left...
    api.failures.push({ match: /\/sync\/watchlist\/shows/, status: 502, times: 10 }); // ...but the run never completes
    let r = await runToEnd();
    for (let i = 0; i < 10 && r.body.run?.phase !== "failed"; i++) {
      await pastRetry();
      r = await runToEnd("continue");
    }
    expect(r.body.run.phase).toBe("failed");
    expect(r.body.done).toBe(true);
    expect(await items("movie")).toEqual(before);
    const { rows: after } = await db().query<{ library_revision: number }>("SELECT library_revision FROM accounts WHERE id = $1", [owner]);
    expect(after[0].library_revision).toBe(rev[0].library_revision);
    // Staged pages of the failed run are dropped when the next run starts.
    api.failures.length = 0;
    await runToEnd();
    const { rows: staged } = await db().query("SELECT 1 FROM trakt_stage WHERE account_id = $1", [owner]);
    expect(staged).toHaveLength(0);
  });

  it("fails cleanly on a rejected request instead of retrying", async () => {
    api.failures.push({ match: /ratings/, status: 403 });
    const r = await runToEnd();
    expect(r.body).toMatchObject({ done: true, run: { phase: "failed" } });
    expect(requestsTo("/users/me/ratings")).toHaveLength(1);
    expect(await items("movie")).toHaveLength(0);
  });

  it("keeps local ids stable, soft-removes missing items and reuses ids on return", async () => {
    await runToEnd();
    const first = await items("movie");
    const ids = new Map(first.map((m) => [m.title, m.id]));

    const saved = api.data.historyMovies;
    api.data.historyMovies = saved.filter((h) => (h as { movie: { title: string } }).movie.title !== "Movie 5");
    await runToEnd();
    const second = await items("movie");
    const gone = byTitle(second, "Movie 5");
    expect(gone.removed).toBe(true);
    expect(gone.id).toBe(ids.get("Movie 5"));
    for (const m of second) expect(m.id).toBe(ids.get(m.title));
    // Other units and sources are untouched by the movie removal.
    expect((await items("show")).every((s) => !s.removed)).toBe(true);

    api.data.historyMovies = saved;
    await runToEnd();
    const third = await items("movie");
    expect(byTitle(third, "Movie 5")).toMatchObject({ removed: false, id: ids.get("Movie 5") });
  });

  it("only ever sends GET requests to the API, with API headers; images get none", async () => {
    await runToEnd();
    const movie1 = byTitle(await items("movie"), "Movie 1");
    expect((await artwork(movie1.id)).status).toBe(200);
    expect(api.requests.length).toBeGreaterThan(10);
    for (const r of api.requests) {
      expect(r.method).toBe("GET");
      expect(r.headers["trakt-api-key"]).toBe(TRAKT_CLIENT);
      expect(r.headers["trakt-api-version"]).toBe("2");
      expect(r.headers.authorization).toMatch(/^Bearer /);
      expect(r.redirect).toBe("error");
    }
    expect(api.imageRequests.length).toBe(1);
    for (const r of api.imageRequests) {
      expect(r.method).toBe("GET");
      expect(r.redirect).toBe("error");
      expect(r.headers.authorization).toBeUndefined();
      expect(r.headers["trakt-api-key"]).toBeUndefined();
      expect(r.headers["user-agent"]).toBeUndefined();
    }
  });

  it("does nothing until Trakt is connected", async () => {
    const other = await seedAccount(database);
    const s = await sessionFor(database, other);
    const n = api.requests.length;
    expect((await call("GET", "/api/sync/trakt", { session: s })).body).toEqual({ run: null, done: true, lastSyncedAt: null, connected: false });
    expect((await sync("start", s)).body).toMatchObject({ done: true, connected: false });
    expect(api.requests.length).toBe(n);
  });

  it("cancels an active run when Trakt is disconnected", async () => {
    await db().query("INSERT INTO passkeys(credential_id, account_id, public_key, counter) VALUES ('cred', $1, '\\x00', 0)", [owner]);
    await sync("start");
    const r = await call("DELETE", "/api/account/link/trakt", { session, body: { confirmed: true } });
    expect(r.status).toBe(200);
    const { rows } = await db().query<{ phase: string; error: string }>("SELECT phase, error FROM trakt_runs WHERE account_id = $1", [owner]);
    expect(rows[0]).toMatchObject({ phase: "failed", error: "disconnected" });
    expect((await sync("continue")).body).toMatchObject({ connected: false });
  });
});

// ---------------------------------------------------------------------------

describe("Trakt artwork", () => {
  const imageUrl = (kind: string, id: number) => `${IMG}/${kind}/${id}/posters/thumb/p.jpg.webp`;

  it("allows only Trakt's HTTPS image CDN paths", () => {
    const cfg = getConfig();
    expect(artworkAllowed("https://walter-r2.trakt.tv/images/movies/1/p.webp", cfg)).toBe(true);
    expect(artworkAllowed("http://walter-r2.trakt.tv/images/movies/1/p.webp", cfg)).toBe(false);
    expect(artworkAllowed("https://walter-r2.trakt.tv/other/p.webp", cfg)).toBe(false);
    expect(artworkAllowed("https://walter-r2.trakt.tv/images/../secret", cfg)).toBe(false);
    expect(artworkAllowed("https://walter-r2.trakt.tv:8443/images/p.webp", cfg)).toBe(false);
    expect(artworkAllowed("https://user:pw@walter-r2.trakt.tv/images/p.webp", cfg)).toBe(false);
    expect(artworkAllowed("https://walter-r2.trakt.tv/images/p.webp?x=1", cfg)).toBe(false);
    expect(artworkAllowed("https://evil.example/images/p.webp", cfg)).toBe(false);
    expect(artworkAllowed("https://walter-r2.trakt.tv.evil.example/images/p.webp", cfg)).toBe(false);
    // The loopback stub is not allowed outside the development test guard.
    expect(artworkAllowed("http://127.0.0.1:4000/images/p.webp", cfg)).toBe(false);
    expect(absoluteImageUrl("walter-r2.trakt.tv/images/a.webp")).toBe("https://walter-r2.trakt.tv/images/a.webp");
    expect(absoluteImageUrl("//walter-r2.trakt.tv/images/a.webp")).toBe("https://walter-r2.trakt.tv/images/a.webp");
    expect(isWebp(new Uint8Array(WEBP))).toBe(true);
    expect(isWebp(new Uint8Array(PNG))).toBe(false);
  });

  it("keeps current scheme-less Trakt posters without trusting arbitrary CDN URLs", () => {
    const path = "media.trakt.tv/movies/884/medium/poster.webp";
    const snap = normalizeTrakt(
      { historyMovies: [watchMovie(movie(884, "A", { images: { poster: [path] } }))], historyEpisodes: [], ratings: [], watchlist: [], showSeasons: [] },
      { imageAllowed: (url) => artworkAllowed(url) },
    );
    expect(snap.movie[0].data.artwork).toBe(`https://${path}`);
    for (const kind of ["shows", "seasons"]) expect(artworkAllowed(`https://${path.replace("movies", kind)}`)).toBe(true);
    for (const url of [`http://${path}`, `https://${path}?x=1`, `https://${path.replace(".tv/", ".tv.example/")}`, `https://${path.replace("movies", "users")}`]) {
      expect(artworkAllowed(url)).toBe(false);
    }
  });

  it("does not store artwork from other hosts", () => {
    const snap = normalizeTrakt(
      { historyMovies: [watchMovie(movie(1, "A", { images: { poster: ["https://evil.example/images/a.webp"] } }))], historyEpisodes: [], ratings: [], watchlist: [], showSeasons: [] },
      { imageAllowed: (u) => artworkAllowed(u) },
    );
    expect(snap.movie[0].data.artwork).toBeNull();
  });

  it("fetches once, caches for everyone and serves only to owners", async () => {
    await runToEnd();
    const m = byTitle(await items("movie"), "Movie 1");
    const get = artwork;
    const res = await get(m.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("cache-control")).toMatch(/^private/);
    expect(Buffer.from(await res.arrayBuffer()).equals(WEBP)).toBe(true);
    expect(api.imageRequests.map((r) => r.url)).toEqual([imageUrl("movies", 1)]);
    const again = await get(m.id);
    expect(again.status).toBe(200);
    expect(api.imageRequests).toHaveLength(1); // served from artwork_cache
    const { rows } = await db().query("SELECT 1 FROM artwork_cache");
    expect(rows).toHaveLength(1);
    expect((await db().query("SELECT 1 FROM trakt_images")).rows).toHaveLength(0);

    // Another owner can never read this row's art, even with a valid session.
    const other = await seedAccount(database);
    const otherSession = await sessionFor(database, other);
    expect((await get(m.id, otherSession)).status).toBe(404);
    // A second owner of a row with the same poster is served from the shared cache, no new fetch.
    const { rows: copy } = await db().query<{ id: string }>(
      "INSERT INTO media_items(account_id, source, unit, external_key, data) SELECT $1, source, unit, external_key, data FROM media_items WHERE id = $2 RETURNING id",
      [other, m.id],
    );
    const shared = await get(copy[0].id, otherSession);
    expect(shared.status).toBe(200);
    expect(Buffer.from(await shared.arrayBuffer()).equals(WEBP)).toBe(true);
    expect(api.imageRequests).toHaveLength(1);
    // Seasons and episodes fall back to the show's poster.
    const ep = byTitle(await items("episode"), "Severance · S01E01 · Ep 1");
    expect((await get(ep.id)).status).toBe(200);
    expect(api.imageRequests.at(-1)!.url).toBe(imageUrl("shows", 10));
    // Not a number, not a row: 404, never a URL fetch.
    expect((await get("https%3A%2F%2Fevil.example%2Fx")).status).toBe(404);
    expect((await get(999999)).status).toBe(404);
  });

  it("refuses oversized, non-WebP and failed images with a 404 (typeset fallback)", async () => {
    await runToEnd();
    const get = (id: number) => artwork(id);
    const movies = await items("movie");
    api.images.set(imageUrl("movies", 2), { status: 200, body: Buffer.concat([WEBP, Buffer.alloc(ARTWORK_MAX_BYTES)]) });
    api.images.set(imageUrl("movies", 3), { status: 200, body: PNG, headers: { "content-type": "image/png" } });
    api.images.set(imageUrl("movies", 4), { status: 500, body: Buffer.alloc(0) });
    api.images.set(imageUrl("movies", 5), { status: 302, body: Buffer.alloc(0), headers: { location: "https://evil.example/x.webp" } });
    for (const n of [2, 3, 4, 5]) expect((await get(byTitle(movies, `Movie ${n}`).id)).status).toBe(404);
    const { rows } = await db().query("SELECT 1 FROM artwork_cache");
    expect(rows).toHaveLength(0); // failures are never cached
    // A row with no artwork at all has no image and a 404.
    await db().query("UPDATE media_items SET data = jsonb_set(data, '{artwork}', 'null') WHERE account_id = $1 AND unit = 'movie' AND data->>'title' = 'Movie 6'", [owner]);
    const m6 = byTitle(await items("movie"), "Movie 6");
    expect(m6.image).toBeNull();
    expect((await get(m6.id)).status).toBe(404);
  });

  it("serves without storing once the shared cache is full", async () => {
    await runToEnd();
    const m = byTitle(await items("movie"), "Movie 1");
    const res = await serveArtwork(owner, String(m.id), 0);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(WEBP)).toBe(true);
    expect((await db().query("SELECT 1 FROM artwork_cache")).rows).toHaveLength(0);
    await serveArtwork(owner, String(m.id), 0);
    expect(api.imageRequests).toHaveLength(2); // nothing cached, so fetched again
  });
});
