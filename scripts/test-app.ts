// `pnpm test:app` — runs the real Next app (dev mode) against a disposable in-memory Postgres (PGlite over a
// loopback socket), a loopback stub of Hardcover's OAuth + GraphQL endpoints and a loopback stub of
// Trakt (PKCE OAuth, settings, history, ratings, watchlists, season counts and a tiny WebP image host).
// No credentials, no external writes. Sign in through the normal buttons; the stubs approve instantly.

import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { pgDatabase } from "../src/server/db";
import { migrate } from "../src/server/migrations";

const APP_PORT = Number(process.env.PORT ?? 3100);
/** Public test client id for the Trakt stub (not a secret; never sent to the real Trakt). */
const TRAKT_CLIENT_ID = "test-trakt-client-0001";
const OL = (isbn: string) => `https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg`;

type Fixture = { id: number; title: string; author: string; isbn?: string; category?: number; genres: string[]; series?: [number, string, number]; rating?: number | null; status?: number; privacy?: number; pages?: number; year?: number };

const BOOKS: Fixture[] = [
  { id: 1, title: "Dune", author: "Frank Herbert", isbn: "9780441172719", genres: ["Fiction", "Science Fiction"], rating: 5, year: 1965, pages: 617 },
  { id: 2, title: "The Left Hand of Darkness", author: "Ursula K. Le Guin", isbn: "9780441478125", genres: ["Fiction", "Science Fiction"], rating: 5, year: 1969 },
  { id: 3, title: "Hyperion", author: "Dan Simmons", isbn: "9780385249492", genres: ["Fiction", "Science Fiction"], rating: 4.5, series: [301, "Hyperion Cantos", 1], year: 1989 },
  { id: 4, title: "The Dispossessed", author: "Ursula K. Le Guin", isbn: "9780061054884", genres: ["Fiction", "Science Fiction"], rating: 4.5, year: 1974 },
  { id: 5, title: "Exhalation", author: "Ted Chiang", isbn: "9781101947883", category: 8, genres: ["Fiction", "Science Fiction"], rating: 5, year: 2019 },
  { id: 6, title: "Children of Time", author: "Adrian Tchaikovsky", isbn: "9781447273301", genres: ["Fiction", "Science Fiction"], rating: 4, series: [302, "Children of Time", 1], year: 2015 },
  { id: 7, title: "Blindsight", author: "Peter Watts", isbn: "9780765319647", genres: ["Fiction", "Science Fiction", "Horror"], rating: 4, year: 2006 },
  { id: 8, title: "Ancillary Justice", author: "Ann Leckie", isbn: "9780316246620", genres: ["Fiction", "Science Fiction"], rating: 4, series: [303, "Imperial Radch", 1], year: 2013 },
  { id: 9, title: "A Memory Called Empire", author: "Arkady Martine", isbn: "9781250186430", genres: ["Fiction", "Science Fiction"], rating: 4, series: [304, "Teixcalaan", 1], year: 2019 },
  { id: 10, title: "The Fifth Season", author: "N. K. Jemisin", isbn: "9780316229296", genres: ["Fiction", "Fantasy"], rating: 5, series: [305, "The Broken Earth", 1], year: 2015 },
  { id: 11, title: "Neuromancer", author: "William Gibson", isbn: "9780441569595", genres: ["Fiction", "Science Fiction", "Cyberpunk"], rating: 3.5, year: 1984 },
  { id: 12, title: "Snow Crash", author: "Neal Stephenson", isbn: "9780553380958", genres: ["Fiction", "Science Fiction", "Cyberpunk"], rating: 3.5, year: 1992 },
  { id: 13, title: "Foundation", author: "Isaac Asimov", isbn: "9780553293357", genres: ["Fiction", "Science Fiction"], rating: 3, series: [306, "Foundation", 1], year: 1951 },
  { id: 14, title: "Solaris", author: "Stanisław Lem", isbn: "9780156027601", genres: ["Fiction", "Science Fiction"], rating: 4, year: 1961, privacy: 3 },
  { id: 15, title: "Piranesi", author: "Susanna Clarke", isbn: "9781635575637", genres: ["Fiction", "Fantasy"], rating: 5, year: 2020 },
  { id: 16, title: "Kindred", author: "Octavia E. Butler", isbn: "9780807083697", genres: ["Fiction", "Science Fiction"], rating: 4.5, year: 1979 },
  { id: 17, title: "Parable of the Sower", author: "Octavia E. Butler", isbn: "9780446675505", genres: ["Fiction", "Science Fiction"], rating: 4.5, year: 1993 },
  { id: 18, title: "The Martian", author: "Andy Weir", isbn: "9780553418026", genres: ["Fiction", "Science Fiction"], rating: 3.5, year: 2011 },
  { id: 19, title: "Project Hail Mary", author: "Andy Weir", isbn: "9780593135204", genres: ["Fiction", "Science Fiction"], rating: 4, year: 2021 },
  { id: 20, title: "The Three-Body Problem", author: "Cixin Liu", isbn: "9780765382030", genres: ["Fiction", "Science Fiction"], rating: 3.5, series: [307, "Remembrance of Earth's Past", 1], year: 2008 },
  { id: 21, title: "A Fire Upon the Deep", author: "Vernor Vinge", isbn: "9780812515282", genres: ["Fiction", "Science Fiction"], rating: 4, year: 1992 },
  { id: 22, title: "The Lathe of Heaven", author: "Ursula K. Le Guin", isbn: "9781416556961", genres: ["Fiction", "Science Fiction"], rating: 4, year: 1971 },
  { id: 23, title: "Stories of Your Life and Others", author: "Ted Chiang", isbn: "9781101972120", category: 8, genres: ["Fiction", "Science Fiction"], rating: 5, year: 2002 },
  { id: 24, title: "All Systems Red", author: "Martha Wells", isbn: "9780765397539", category: 2, genres: ["Fiction", "Science Fiction"], rating: 4.5, series: [900, "The Murderbot Diaries", 1], year: 2017 },
  { id: 25, title: "Artificial Condition", author: "Martha Wells", isbn: "9781250186928", category: 2, genres: ["Fiction", "Science Fiction"], rating: 4, series: [900, "The Murderbot Diaries", 2], year: 2018 },
  { id: 26, title: "Rogue Protocol", author: "Martha Wells", isbn: "9781250191786", category: 2, genres: ["Fiction", "Science Fiction"], rating: 4, series: [900, "The Murderbot Diaries", 3], year: 2018 },
  { id: 27, title: "Binti", author: "Nnedi Okorafor", category: 2, genres: ["Fiction", "Science Fiction"], rating: 3.5, year: 2015 },
  { id: 28, title: "The Lady Astronaut of Mars", author: "Mary Robinette Kowal", category: 3, genres: ["Fiction", "Science Fiction"], rating: 3, year: 2013 },
  { id: 29, title: "Sapiens", author: "Yuval Noah Harari", genres: ["Nonfiction", "History"], rating: 3.5, year: 2011 },
  { id: 30, title: "The Emperor of All Maladies", author: "Siddhartha Mukherjee", genres: ["Nonfiction", "Science"], rating: 5, year: 2010 },
  { id: 31, title: "Thinking, Fast and Slow", author: "Daniel Kahneman", genres: ["Nonfiction", "Psychology"], rating: 4, year: 2011 },
  { id: 32, title: "The Power Broker: Robert Moses and the Fall of New York", author: "Robert A. Caro", genres: ["Nonfiction", "History", "Biography"], rating: 5, year: 1974, pages: 1336 },
  { id: 33, title: "Educated", author: "Tara Westover", genres: ["Nonfiction", "Memoir"], rating: 4, year: 2018 },
  { id: 34, title: "The Gene", author: "Siddhartha Mukherjee", genres: ["Nonfiction", "Science"], rating: 4, year: 2016 },
  { id: 35, title: "Leaves of Grass", author: "Walt Whitman", category: 7, genres: ["Poetry"], rating: 3, year: 1855 },
  { id: 36, title: "A Book With No Metadata", author: "Unknown Author", genres: [], rating: null },
  { id: 37, title: "On My To-Read Pile", author: "Someone Else", genres: ["Fiction"], status: 1 },
  { id: 38, title: "Did Not Finish This One", author: "Another Writer", genres: ["Fiction"], status: 5, rating: 1.5 },
];

function userBook(b: Fixture) {
  return {
    id: 50_000 + b.id,
    status_id: b.status ?? 3,
    rating: b.rating ?? null,
    date_added: "2024-01-15",
    first_read_date: "2024-02-01",
    last_read_date: `202${b.id % 5}-0${(b.id % 9) + 1}-1${b.id % 9}`,
    read_count: b.status === 1 ? 0 : 1,
    privacy_setting_id: b.privacy ?? 1,
    book: {
      id: b.id,
      title: b.title,
      slug: b.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, ""),
      pages: b.pages ?? 280 + ((b.id * 37) % 300),
      release_year: b.year ?? 2000,
      book_category_id: b.category ?? 1,
      cached_contributors: [{ author: { name: b.author }, contribution: null }],
      cached_tags: { Genre: b.genres.map((tag) => ({ tag, tagSlug: tag.toLowerCase(), count: 10 })), Mood: [{ tag: "reflective", count: 3 }] },
      image: b.isbn ? { url: OL(b.isbn), color: null, width: 300, height: 450 } : null,
      book_series: b.series ? [{ position: b.series[2], featured: true, series: { id: b.series[0], name: b.series[1] } }] : [],
    },
  };
}

const LISTS = [
  { id: 701, name: "Favourites", books_count: 6 },
  { id: 702, name: "Book club 2024", books_count: 4 },
];
const LIST_BOOKS = [
  ...[1, 2, 5, 10, 15, 30].map((book_id, i) => ({ id: 8000 + i, list_id: 701, book_id })),
  ...[15, 19, 33, 29].map((book_id, i) => ({ id: 8100 + i, list_id: 702, book_id })),
];

// ---------------------------------------------------------------------------
// Trakt fixtures: movies and TV with history over several pages, ratings, all four watchlists,
// specials, a ratings-only movie and watchlist-only titles.

/**
 * A 2:3 lossless WebP in one colour, so stub posters look like posters (clients treat a 1x1 image as
 * missing art). Every prefix code has a single symbol, so the pixels take no bits at all.
 */
function posterWebp(seed: number, width = 200, height = 300): Buffer {
  const hue = (seed * 47) % 360;
  const f = (n: number) => {
    const k = (n + hue / 30) % 12;
    return Math.round(255 * (0.36 - 0.24 * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  const [r, g, b] = [f(0), f(8), f(4)];
  const bits: number[] = [];
  const put = (value: number, n: number) => {
    for (let i = 0; i < n; i++) bits.push((value >> i) & 1);
  };
  put(0, 3); // no transform, no colour cache, no meta prefix codes
  for (const symbol of [g, r, b, 255]) (put(0b101, 3), put(symbol, 8)); // simple code, one 8-bit symbol
  put(0b001, 3), put(0, 1); // distance: one 1-bit symbol, 0
  const body = Buffer.alloc(5 + Math.ceil(bits.length / 8));
  body[0] = 0x2f;
  body.writeUInt32LE((width - 1) | ((height - 1) << 14), 1);
  bits.forEach((bit, i) => (body[5 + (i >> 3)] |= bit << (i & 7)));
  const padded = body.length + (body.length & 1);
  const out = Buffer.alloc(20 + padded);
  out.write("RIFF", 0);
  out.writeUInt32LE(12 + padded, 4);
  out.write("WEBPVP8L", 8);
  out.writeUInt32LE(body.length, 16);
  body.copy(out, 20);
  return out;
}

type TMovie = { id: number; title: string; year: number; genres: string[] };
const T_MOVIES: TMovie[] = [
  { id: 101, title: "Arrival", year: 2016, genres: ["science-fiction", "drama"] },
  { id: 102, title: "Paddington 2", year: 2017, genres: ["comedy", "family"] },
  { id: 103, title: "Spirited Away", year: 2001, genres: ["animation", "fantasy"] },
  { id: 104, title: "Mad Max: Fury Road", year: 2015, genres: ["action", "science-fiction"] },
  { id: 105, title: "In the Mood for Love", year: 2000, genres: ["drama", "romance"] },
  { id: 106, title: "Parasite", year: 2019, genres: ["thriller", "drama"] },
  { id: 107, title: "The Grand Budapest Hotel", year: 2014, genres: ["comedy"] },
  { id: 108, title: "Heat", year: 1995, genres: ["crime", "thriller"] },
  { id: 109, title: "Rated But Never Logged", year: 1999, genres: ["drama"] },
  { id: 110, title: "On My Watchlist", year: 2024, genres: ["documentary"] },
];
type TShow = { id: number; title: string; year: number; network: string; genres: string[]; seasons: { number: number; aired: number }[] };
const T_SHOWS: TShow[] = [
  { id: 201, title: "Severance", year: 2022, network: "Apple TV+", genres: ["drama", "mystery"], seasons: [{ number: 0, aired: 1 }, { number: 1, aired: 9 }, { number: 2, aired: 10 }] },
  { id: 202, title: "Fleabag", year: 2016, network: "BBC Three", genres: ["comedy", "drama"], seasons: [{ number: 1, aired: 6 }, { number: 2, aired: 6 }] },
  { id: 203, title: "The Expanse", year: 2015, network: "Syfy", genres: ["science-fiction"], seasons: [{ number: 1, aired: 10 }, { number: 2, aired: 13 }] },
  { id: 204, title: "Watchlist Only Show", year: 2023, network: "HBO", genres: ["drama"], seasons: [{ number: 1, aired: 8 }] },
];
const episodeId = (show: number, season: number, n: number) => show * 10_000 + season * 100 + n;

function traktFixtures(imageBase: string) {
  const images = (kind: string, id: number) => ({ poster: [`${imageBase}/images/${kind}/${id}/poster.webp`], fanart: [] });
  const movie = (m: TMovie) => ({ title: m.title, year: m.year, ids: { trakt: m.id, slug: m.title.toLowerCase().replace(/[^a-z0-9]+/g, "-") }, genres: m.genres, images: images("movies", m.id) });
  const show = (s: TShow) => ({ title: s.title, year: s.year, network: s.network, ids: { trakt: s.id, slug: s.title.toLowerCase().replace(/[^a-z0-9]+/g, "-") }, genres: s.genres, images: images("shows", s.id) });
  const episode = (s: TShow, season: number, n: number) => ({ season, number: n, title: season === 0 ? `Special ${n}` : `Episode ${n} of ${s.title}`, ids: { trakt: episodeId(s.id, season, n) }, first_aired: `${s.year + Math.max(0, season - 1)}-01-0${n % 9 || 1}T00:00:00.000Z` });
  const at = (i: number) => new Date(Date.UTC(2024, 0, 1) + i * 86_400_000).toISOString();
  let hid = 900_000;
  const historyMovies = T_MOVIES.slice(0, 8).flatMap((m, i) => Array.from({ length: i % 3 === 0 ? 2 : 1 }, (_, k) => ({ id: hid++, watched_at: at(i * 3 + k), action: "watch", type: "movie", movie: movie(m) })));
  const watched: [TShow, number, number][] = [
    ...Array.from({ length: 9 }, (_, i) => [T_SHOWS[0], 1, i + 1] as [TShow, number, number]),
    ...Array.from({ length: 4 }, (_, i) => [T_SHOWS[0], 2, i + 1] as [TShow, number, number]),
    [T_SHOWS[0], 0, 1],
    ...Array.from({ length: 6 }, (_, i) => [T_SHOWS[1], 1, i + 1] as [TShow, number, number]),
    ...Array.from({ length: 6 }, (_, i) => [T_SHOWS[1], 2, i + 1] as [TShow, number, number]),
    ...Array.from({ length: 3 }, (_, i) => [T_SHOWS[2], 1, i + 1] as [TShow, number, number]),
  ];
  const historyEpisodes = watched.map(([s, season, n], i) => ({ id: hid++, watched_at: at(40 + i), action: "watch", type: "episode", episode: episode(s, season, n), show: show(s) }));
  const ratings = [
    ...T_MOVIES.slice(0, 7).map((m, i) => ({ rated_at: at(60 + i), rating: 10 - i, type: "movie", movie: movie(m) })),
    { rated_at: at(70), rating: 7, type: "movie", movie: movie(T_MOVIES[8]) },
    { rated_at: at(71), rating: 9, type: "show", show: show(T_SHOWS[0]) },
    { rated_at: at(72), rating: 10, type: "show", show: show(T_SHOWS[1]) },
    { rated_at: at(73), rating: 8, type: "season", season: { number: 1, ids: { trakt: 3001 } }, show: show(T_SHOWS[0]) },
    { rated_at: at(74), rating: 9, type: "episode", episode: episode(T_SHOWS[0], 1, 9), show: show(T_SHOWS[0]) },
  ];
  const watchlist: Record<string, unknown[]> = {
    movies: [{ rank: 1, id: 1, listed_at: at(80), type: "movie", movie: movie(T_MOVIES[9]) }],
    shows: [{ rank: 1, id: 2, listed_at: at(81), type: "show", show: show(T_SHOWS[3]) }],
    seasons: [{ rank: 1, id: 3, listed_at: at(82), type: "season", season: { number: 2, ids: { trakt: 3002 } }, show: show(T_SHOWS[2]) }],
    episodes: [{ rank: 1, id: 4, listed_at: at(83), type: "episode", episode: episode(T_SHOWS[2], 2, 1), show: show(T_SHOWS[2]) }],
  };
  const seasons = new Map(T_SHOWS.map((s) => [String(s.id), s.seasons.map((x) => ({ number: x.number, ids: { trakt: s.id * 10 + x.number }, title: x.number === 0 ? "Specials" : `Season ${x.number}`, episode_count: x.aired, aired_episodes: x.aired, first_aired: `${s.year + Math.max(0, x.number - 1)}-01-01T00:00:00.000Z` }))]));
  return { historyMovies, historyEpisodes, ratings, watchlist, seasons };
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString();
}

async function main() {
  // Database
  const pglite = new PGlite();
  const pgServer = new PGLiteSocketServer({ db: pglite, host: "127.0.0.1", port: 0, maxConnections: 4 });
  await pgServer.start();
  const pgPort = Number(pgServer.getServerConn().split(":").pop());
  const dbUrl = `postgres://postgres:postgres@127.0.0.1:${pgPort}/postgres?sslmode=disable`;
  const database = pgDatabase(dbUrl, 1);
  await migrate(database);
  await database.end?.();

  // Stub provider
  const stub = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/oauth2/authorize") {
      const back = new URL(url.searchParams.get("redirect_uri")!);
      back.searchParams.set("code", randomUUID());
      back.searchParams.set("state", url.searchParams.get("state")!);
      back.searchParams.set("iss", `http://127.0.0.1:${(stub.address() as AddressInfo).port}`);
      res.writeHead(302, { location: back.toString() });
      return res.end();
    }
    if (url.pathname === "/oauth2/token") return send(200, { access_token: `at-${randomUUID()}`, refresh_token: `rt-${randomUUID()}`, token_type: "bearer", expires_in: 3600 });
    if (url.pathname === "/oauth2/revoke") return send(200, {});
    if (url.pathname === "/v1/graphql") {
      const { query, variables } = JSON.parse(await readBody(req));
      const op = /query (\w+)/.exec(query)?.[1];
      const page = <T extends { id: number }>(rows: T[], n: number) => rows.filter((r) => r.id > variables.cursor).slice(0, n);
      if (op === "Me") return send(200, { data: { me: [{ id: 4242, username: "test-reader" }] } });
      if (op === "Library") return send(200, { data: { user_books: page(BOOKS.map(userBook), 100) } });
      if (op === "Lists") return send(200, { data: { lists: page(LISTS, 100) } });
      if (op === "ListBooks") return send(200, { data: { list_books: page(LIST_BOOKS.filter((l) => variables.ids.includes(l.list_id)), 1000) } });
      return send(200, { errors: [{ message: "unknown operation" }] });
    }
    send(404, {});
  });
  await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
  const stubUrl = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;

  // Stub Trakt: auth, API and the image host on one loopback origin (allowed only under the test guard).
  const trakt = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const base = `http://127.0.0.1:${(trakt.address() as AddressInfo).port}`;
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/oauth/authorize") {
      const back = new URL(url.searchParams.get("redirect_uri")!);
      back.searchParams.set("code", randomUUID());
      back.searchParams.set("state", url.searchParams.get("state")!);
      res.writeHead(302, { location: back.toString() });
      return res.end();
    }
    if (url.pathname === "/oauth/token" && req.method === "POST") {
      await readBody(req);
      return send(200, { access_token: `tat-${randomUUID()}`, refresh_token: `trt-${randomUUID()}`, token_type: "bearer", expires_in: 86400, scope: "public", created_at: Math.floor(Date.now() / 1000) });
    }
    if (url.pathname === "/oauth/revoke" && req.method === "POST") return send(200, {});
    if (url.pathname.startsWith("/images/")) {
      const poster = posterWebp(Number(/\/(\d+)\//.exec(url.pathname)?.[1] ?? 0));
      res.writeHead(200, { "content-type": "image/webp", "content-length": String(poster.length) });
      return res.end(poster);
    }
    // The API is read-only for SwipeSort: refuse anything but GET, and unauthenticated calls.
    if (req.method !== "GET") return send(405, { error: "SwipeSort must never write to Trakt" });
    if (!req.headers.authorization?.startsWith("Bearer ") || req.headers["trakt-api-key"] !== TRAKT_CLIENT_ID) return send(401, {});
    const fx = traktFixtures(base);
    // Small pages so history spans several of them; page counts in headers like the real API.
    const paged = (rows: unknown[], size = 5) => {
      const page = Math.max(1, Number(url.searchParams.get("page") ?? 1) || 1);
      const count = Math.max(1, Math.ceil(rows.length / size));
      send(200, rows.slice((page - 1) * size, page * size), {
        "x-pagination-page": String(page),
        "x-pagination-limit": String(size),
        "x-pagination-page-count": String(count),
        "x-pagination-item-count": String(rows.length),
      });
    };
    if (url.pathname === "/users/settings") return send(200, { user: { username: "test-watcher", private: false, ids: { slug: "test-watcher", uuid: "test-trakt-uuid-0001" } }, account: { timezone: "UTC" } });
    if (url.pathname === "/users/me/history/movies") return paged(fx.historyMovies);
    if (url.pathname === "/users/me/history/episodes") return paged(fx.historyEpisodes, 10);
    if (url.pathname === "/users/me/ratings") return paged(fx.ratings, 100);
    const wl = /^\/sync\/watchlist\/(movies|shows|seasons|episodes)\/rank\/asc$/.exec(url.pathname);
    if (wl) return paged(fx.watchlist[wl[1]], 100);
    const seasons = /^\/shows\/(\d+)\/seasons$/.exec(url.pathname);
    if (seasons) return fx.seasons.has(seasons[1]) ? send(200, fx.seasons.get(seasons[1])) : send(404, {});
    send(404, {});
  });
  await new Promise<void>((r) => trakt.listen(0, "127.0.0.1", r));
  const traktUrl = `http://127.0.0.1:${(trakt.address() as AddressInfo).port}`;

  const env = {
    ...process.env,
    BOOKSWIPE_TEST_MODE: "1",
    BOOKSWIPE_TEST_PROVIDER: stubUrl,
    BOOKSWIPE_TEST_TRAKT: traktUrl,
    TRAKT_CLIENT_ID,
    DATABASE_URL: dbUrl,
    DATABASE_POOL_MAX: "1",
    APP_ORIGIN: `http://localhost:${APP_PORT}`,
    HARDCOVER_CLIENT_ID: "test-client",
    HARDCOVER_CLIENT_SECRET: randomBytes(16).toString("hex"),
    TOKEN_KEY: randomBytes(32).toString("base64"),
    TAKEDOWN_EMAIL: "takedown@example.test",
  };
  console.log(`[test:app] database 127.0.0.1:${pgPort} · stub Hardcover ${stubUrl} · stub Trakt ${traktUrl}`);
  console.log(`[test:app] open http://localhost:${APP_PORT}`);
  console.log(`[test:app] kill -USR1 ${process.pid} takes the app server down (the database and stubs stay up), kill -USR2 brings it back`);
  // The app server alone can go down and come back, so a client can be taken offline and reconnect
  // to the same database, accounts and sessions.
  let paused = false;
  const serve = () => {
    const child = spawn("pnpm", ["exec", "next", "dev", "-p", String(APP_PORT), "-H", "localhost"], { env, stdio: "inherit", detached: true });
    child.on("exit", (code) => {
      if (paused) return console.log("[test:app] app server down");
      stub.close();
      trakt.close();
      void pgServer.stop().then(() => process.exit(code ?? 0));
    });
    return child;
  };
  // Next runs in its own process group, so the whole tree (pnpm, next, its workers) stops together.
  const kill = (signal: NodeJS.Signals) => {
    try {
      if (child.pid) process.kill(-child.pid, signal);
    } catch {
      /* already gone */
    }
  };
  let child = serve();
  process.on("SIGUSR1", () => {
    if (paused) return;
    paused = true;
    kill("SIGTERM");
  });
  process.on("SIGUSR2", () => {
    if (!paused) return;
    paused = false;
    console.log("[test:app] app server back up");
    child = serve();
  });
  const stop = async () => {
    paused = true;
    kill("SIGTERM");
    stub.close();
    trakt.close();
    await pgServer.stop();
    await pglite.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

void main();
