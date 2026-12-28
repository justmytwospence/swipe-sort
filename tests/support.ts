// Shared test harness: isolated in-memory Postgres (PGlite) per test file, two owners, sanitized
// Hardcover fixtures, and a fetch stub for the OAuth and GraphQL endpoints.

import { PGlite } from "@electric-sql/pglite";
import { randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import type { Database, Queryable, Row } from "@/server/db";
import { setDatabase } from "@/server/db";
import { migrate } from "@/server/migrations";
import { resetConfigCache } from "@/server/config";
import { normalize, type RawUserBook } from "@/domain/library";

export const ORIGIN = "http://localhost:3000";

export const TRAKT_CLIENT = "a".repeat(64);

/** Server settings for tests: Hardcover on by default, Trakt only when asked. */
export function testEnv(opts: { hardcover?: boolean; trakt?: boolean } = {}) {
  Object.assign(process.env, {
    APP_ORIGIN: ORIGIN,
    HARDCOVER_CLIENT_ID: "test-client",
    HARDCOVER_CLIENT_SECRET: "test-secret",
    TOKEN_KEY: randomBytes(32).toString("base64"),
    TAKEDOWN_EMAIL: "takedown@example.com",
  });
  if (opts.hardcover === false) {
    delete process.env.HARDCOVER_CLIENT_ID;
    delete process.env.HARDCOVER_CLIENT_SECRET;
  }
  if (opts.trakt) process.env.TRAKT_CLIENT_ID = TRAKT_CLIENT;
  else delete process.env.TRAKT_CLIENT_ID;
  delete process.env.BOOKSWIPE_TEST_PROVIDER;
  delete process.env.BOOKSWIPE_TEST_TRAKT;
  resetConfigCache();
}

class PgliteDatabase implements Database {
  constructor(public pg: PGlite) {}
  async query<T extends Row = Row>(sql: string, params: unknown[] = []) {
    const r = await this.pg.query<T>(sql, params as unknown[]);
    return { rows: r.rows };
  }
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
    return this.pg.transaction(async (tx) => fn({ query: async <R extends Row = Row>(sql: string, params: unknown[] = []) => ({ rows: (await tx.query<R>(sql, params as unknown[])).rows }) }));
  }
  end() {
    return this.pg.close();
  }
}

export async function freshDb(): Promise<PgliteDatabase> {
  const pg = new PGlite();
  const database = new PgliteDatabase(pg);
  await migrate(database);
  setDatabase(database);
  return database;
}

/** A database with only the first `last` migrations applied, to test upgrades; `migrate(db)` finishes it. */
export async function dbThrough(last: number): Promise<PgliteDatabase> {
  const dir = mkdtempSync(join(tmpdir(), "swipesort-db-"));
  const from = join(process.cwd(), "db");
  for (const f of readdirSync(from)) if (Number(f.slice(0, 3)) <= last) copyFileSync(join(from, f), join(dir, f));
  const database = new PgliteDatabase(new PGlite());
  await migrate(database, dir);
  setDatabase(database);
  return database;
}

/** The pre-SwipeSort schema (001 only). */
export const legacyDb = () => dbThrough(1);

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

type FixtureBook = {
  id: number;
  title: string;
  author?: string;
  category?: number;
  tags?: string[];
  genres?: string[];
  series?: { id: number; name: string; position: number; featured?: boolean }[];
  status?: number;
  rating?: number | null;
  privacy?: number;
  pages?: number;
  year?: number;
};

export function rawBook(b: FixtureBook): RawUserBook {
  return {
    id: 10_000 + b.id,
    status_id: b.status ?? 3,
    rating: b.rating ?? null,
    date_added: "2024-01-01",
    first_read_date: "2024-02-01",
    last_read_date: "2024-03-01",
    read_count: 1,
    privacy_setting_id: b.privacy ?? 1,
    book: {
      id: b.id,
      title: b.title,
      slug: b.title.toLowerCase().replace(/\W+/g, "-"),
      pages: b.pages ?? 300,
      release_year: b.year ?? 2000,
      book_category_id: b.category ?? 1,
      cached_contributors: [{ author: { name: b.author ?? "Author " + b.id }, contribution: null }],
      cached_tags: { Genre: (b.genres ?? []).map((tag) => ({ tag })), Tag: (b.tags ?? []).map((tag) => ({ tag })) },
      image: { url: `https://assets.hardcover.app/books/${b.id}.jpg`, color: "#334455", width: 400, height: 600 },
      book_series: (b.series ?? []).map((s) => ({ position: s.position, featured: s.featured ?? false, series: { id: s.id, name: s.name } })),
    },
  };
}

export const LIBRARY: FixtureBook[] = [
  { id: 1, title: "Dune", genres: ["Fiction", "Science Fiction"], rating: 5 },
  { id: 2, title: "The Left Hand of Darkness", genres: ["Fiction", "Science Fiction"], rating: 4.5 },
  { id: 3, title: "All Systems Red", category: 2, genres: ["Fiction", "Science Fiction"], series: [{ id: 900, name: "The Murderbot Diaries", position: 1, featured: true }], rating: 4 },
  { id: 4, title: "Artificial Condition", category: 2, genres: ["Fiction", "Science Fiction"], series: [{ id: 900, name: "The Murderbot Diaries", position: 2, featured: true }], rating: 4 },
  { id: 5, title: "Binti", category: 2, genres: ["Fiction"], rating: 3.5 },
  { id: 6, title: "Sapiens", genres: ["Nonfiction", "History"], rating: 3 },
  { id: 7, title: "Exhalation", category: 8, genres: ["Fiction", "Science Fiction"], rating: 5, privacy: 3 },
  { id: 8, title: "Piranesi", genres: ["Fiction", "Fantasy"], rating: 4.5 },
  { id: 9, title: "Mystery Book", genres: [], rating: null },
  { id: 10, title: "Want To Read", genres: ["Fiction"], status: 1 },
];

/** Insert the fixture library directly (bypassing sync) and return the owner id. */
export async function seedAccount(database: Database, opts: { hardcoverId?: number; books?: FixtureBook[] } = {}): Promise<string> {
  const id = randomUUID();
  const hc = opts.hardcoverId ?? Math.floor(Math.random() * 1e6) + 1;
  await database.query("INSERT INTO accounts(id, hardcover_user_id, username, hardcover_username, library_revision, last_synced_at) VALUES ($1, $2, $3, $3, 1, now())", [id, hc, `reader${hc}`]);
  for (const b of opts.books ?? LIBRARY) {
    const base = normalize(rawBook(b))!;
    await database.query("INSERT INTO library(account_id, book_id, user_book_id, data, lists) VALUES ($1, $2, $3, $4, $5)", [id, base.id, base.userBookId, JSON.stringify(base), []]);
  }
  return id;
}

export async function sessionFor(database: Database, accountId: string): Promise<string> {
  const { sha256 } = await import("@/server/crypto");
  const token = randomBytes(24).toString("base64url");
  await database.query("INSERT INTO sessions(token_hash, account_id, expires_at) VALUES ($1, $2, now() + interval '1 day')", [sha256(token), accountId]);
  return token;
}

export function request(method: string, path: string, opts: { session?: string; body?: unknown; origin?: string | null } = {}): Request {
  const headers: Record<string, string> = {};
  if (opts.session) headers.cookie = `bs_session=${opts.session}`;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
  return new Request(`${ORIGIN}${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
}

export async function call(method: string, path: string, opts: Parameters<typeof request>[2] = {}) {
  const { dispatch } = await import("@/server/routes");
  const segments = path.replace(/^\/api\//, "").split("?")[0].split("/").filter(Boolean);
  const res = await dispatch(request(method, path, opts), segments);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

// ---------------------------------------------------------------------------
// Provider stub
// ---------------------------------------------------------------------------

export type Stub = {
  books: RawUserBook[];
  lists: { id: number; name: string; books_count: number }[];
  listBooks: { id: number; list_id: number; book_id: number }[];
  /** Queue of forced responses for the next GraphQL calls. */
  failures: ("429" | "graphql_error" | "500")[];
  calls: string[];
  refreshes: number;
};

export function stubProvider(stub: Partial<Stub> = {}): Stub {
  const s: Stub = { books: [], lists: [], listBooks: [], failures: [], calls: [], refreshes: 0, ...stub };
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/oauth2/token")) {
      const form = new URLSearchParams(String(init?.body ?? ""));
      if (form.get("grant_type") === "refresh_token") s.refreshes++;
      s.calls.push(`token:${form.get("grant_type")}`);
      return new Response(JSON.stringify({ access_token: `at-${randomUUID()}`, refresh_token: `rt-${randomUUID()}`, token_type: "bearer", expires_in: 3600 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/oauth2/revoke")) return new Response(null, { status: 200 });
    if (url.includes("/v1/graphql")) {
      const { query, variables } = JSON.parse(String(init?.body));
      const op = /query (\w+)/.exec(query)?.[1] ?? "?";
      s.calls.push(op);
      const f = s.failures.shift();
      if (f === "429") return new Response("{}", { status: 429, headers: { "retry-after": "5" } });
      if (f === "500") return new Response("{}", { status: 500 });
      if (f === "graphql_error") return new Response(JSON.stringify({ errors: [{ message: "boom" }] }), { status: 200, headers: { "content-type": "application/json" } });
      const page = <T extends { id: number }>(rows: T[], size: number) => rows.filter((r) => r.id > variables.cursor).sort((a, b) => a.id - b.id).slice(0, size);
      let data: unknown;
      if (op === "Me") data = { me: [{ id: 42, username: "reader" }] };
      else if (op === "Library") data = { user_books: page(s.books, 100) };
      else if (op === "Lists") data = { lists: page(s.lists, 100) };
      else if (op === "ListBooks") data = { list_books: page(s.listBooks.filter((r) => variables.ids.includes(r.list_id)), 1000) };
      return new Response(JSON.stringify({ data }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return real(input, init);
  });
  return s;
}

export const keyOf = (bookId: number) => `b:${bookId}`;

// ---------------------------------------------------------------------------
// Sign-in flow and fetch helpers (added for the auth, sync and share suites)
// ---------------------------------------------------------------------------

/** Value of the named cookie among a response's Set-Cookie headers (undefined when absent). */
export function setCookieValue(headers: Headers, name: string): string | undefined {
  const c = headers.getSetCookie().find((h) => h.startsWith(`${name}=`));
  return c == null ? undefined : decodeURIComponent(c.split(";")[0].slice(name.length + 1));
}

const AUTH_BASE = { hardcover: "auth", trakt: "auth/trakt" } as const;

/** GET /api/auth/start (or /api/auth/trakt/start); returns the redirect, the state and the browser-binding cookie value. */
export async function startLogin(provider: "hardcover" | "trakt" = "hardcover") {
  const { dispatch } = await import("@/server/routes");
  const path = `${AUTH_BASE[provider]}/start`;
  const res = await dispatch(new Request(`${ORIGIN}/api/${path}`), path.split("/"));
  const location = new URL(res.headers.get("location")!, ORIGIN);
  return { res, location, state: location.searchParams.get("state")!, binding: setCookieValue(res.headers, "bs_oauth") };
}

/** GET a provider callback with the given query, an optional bs_oauth cookie and an optional session. */
export async function loginCallback(params: Record<string, string>, binding?: string, opts: { provider?: "hardcover" | "trakt"; session?: string } = {}) {
  const { dispatch } = await import("@/server/routes");
  const cookie: string[] = [];
  if (binding != null) cookie.push(`bs_oauth=${encodeURIComponent(binding)}`);
  if (opts.session) cookie.push(`bs_session=${opts.session}`);
  const headers: Record<string, string> = cookie.length ? { cookie: cookie.join("; ") } : {};
  const path = `${AUTH_BASE[opts.provider ?? "hardcover"]}/callback`;
  const res = await dispatch(new Request(`${ORIGIN}/api/${path}?${new URLSearchParams(params)}`, { headers }), path.split("/"));
  return { res, status: res.status, location: res.headers.get("location"), session: setCookieValue(res.headers, "bs_session") };
}

/** Full OAuth sign-in against the provider stub (which must be installed); Hardcover user 42. */
export async function signIn(): Promise<{ session: string; accountId: string }> {
  const { state, binding } = await startLogin();
  const r = await loginCallback({ code: "x", state, iss: "https://api.hardcover.app" }, binding);
  if (r.status !== 303 || r.location !== "/" || !r.session) throw new Error(`sign-in failed: ${r.status} ${r.location}`);
  const { db } = await import("@/server/db");
  const { rows } = await db().query<{ id: string }>("SELECT id FROM accounts WHERE hardcover_user_id = 42");
  return { session: r.session, accountId: rows[0].id };
}

/** Wrap the current fetch (usually the provider stub) and record every requested URL. */
export function recordFetches(): string[] {
  const urls: string[] = [];
  const inner = globalThis.fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    urls.push(String(input instanceof Request ? input.url : input));
    return inner(input, init);
  });
  return urls;
}

/** Make the token endpoint fail ambiguously (network error) on top of the current fetch stub. */
export function failTokenEndpoint(): void {
  const inner = globalThis.fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input instanceof Request ? input.url : input).includes("/oauth2/token")) return Promise.reject(new TypeError("fetch failed"));
    return inner(input, init);
  });
}

// ---------------------------------------------------------------------------
// Trakt stub (auth endpoints and /users/settings only; library sync is tested elsewhere)
// ---------------------------------------------------------------------------

export type TraktStub = {
  /** The Trakt user the next token exchange signs in as. */
  user: { uuid: string; username: string };
  calls: string[];
  /** JSON bodies sent to the token endpoint. */
  tokenBodies: Record<string, string>[];
  /** Headers sent to /users/settings. */
  settingsHeaders: Record<string, string>[];
  revoked: string[];
  refreshes: number;
  /** Fail the next token request: "reject" answers 400, "network" throws. */
  failToken: ("reject" | "network")[];
};

/** Wrap the current fetch with Trakt's auth and settings endpoints (real hosts never reached). */
export function stubTrakt(stub: Partial<TraktStub> = {}): TraktStub {
  const s: TraktStub = { user: { uuid: "trakt-uuid-1", username: "watcher" }, calls: [], tokenBodies: [], settingsHeaders: [], revoked: [], refreshes: 0, failToken: [], ...stub };
  const inner = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === "https://auth.trakt.tv/oauth/token") {
      const body = JSON.parse(String(init?.body)) as Record<string, string>;
      s.tokenBodies.push(body);
      s.calls.push(`trakt-token:${body.grant_type}`);
      if (body.grant_type === "refresh_token") s.refreshes++;
      const f = s.failToken.shift();
      if (f === "network") throw new TypeError("fetch failed");
      if (f === "reject") return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400, headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify({ access_token: `tat-${randomUUID()}`, refresh_token: `trt-${randomUUID()}`, token_type: "bearer", expires_in: 86400, scope: "public", created_at: 0 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url === "https://auth.trakt.tv/oauth/revoke") {
      s.revoked.push(JSON.parse(String(init?.body)).token);
      s.calls.push("trakt-revoke");
      return new Response("{}", { status: 200 });
    }
    if (url === "https://api.trakt.tv/users/settings") {
      s.calls.push("trakt-settings");
      s.settingsHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()));
      return new Response(JSON.stringify({ user: { username: s.user.username, private: false, ids: { slug: s.user.username, uuid: s.user.uuid } }, account: { timezone: "UTC" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return inner(input, init);
  });
  return s;
}

/** A session cookie value whose sign-in is older than the recent-proof window. */
export async function ageSession(token: string, minutes = 30): Promise<void> {
  const { sha256 } = await import("@/server/crypto");
  const { db } = await import("@/server/db");
  await db().query("UPDATE sessions SET created_at = now() - ($2 || ' minutes')::interval WHERE token_hash = $1", [sha256(token), String(minutes)]);
}
