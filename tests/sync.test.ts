import { beforeEach, describe, expect, it, vi } from "vitest";
import { call, freshDb, rawBook, signIn, stubProvider, testEnv, type Stub } from "./support";
import { db } from "@/server/db";
import { syncPage } from "@/server/sync";
import type { RawUserBook } from "@/domain/library";

const many = (n: number, skip: number[] = []) =>
  Array.from({ length: n }, (_, i) => i + 1)
    .filter((id) => !skip.includes(id))
    .map((id) => rawBook({ id, title: `Book ${id}`, genres: ["Fiction"] }));

let stub: Stub;
let session: string;
let accountId: string;

beforeEach(async () => {
  vi.unstubAllGlobals();
  testEnv();
  await freshDb();
  stub = stubProvider({
    books: many(150),
    lists: [
      { id: 1, name: "Favorites", books_count: 2 },
      { id: 2, name: "Book club", books_count: 1 },
    ],
    listBooks: [
      { id: 1, list_id: 1, book_id: 1 },
      { id: 2, list_id: 1, book_id: 2 },
      { id: 3, list_id: 2, book_id: 2 },
    ],
  });
  ({ session, accountId } = await signIn());
  stub.calls.length = 0;
});

const sync = (action: "start" | "continue") => call("POST", "/api/sync", { session, body: { action } });

/** Start (or resume) and continue until the run is done or waiting; returns the final status. */
async function runToEnd(action: "start" | "continue" = "start") {
  let r = await sync(action);
  for (let i = 0; i < 20 && r.status === 200 && !r.body.done && !r.body.run?.retry_at; i++) r = await sync("continue");
  expect(r.status).toBe(200);
  return r.body;
}

const library = async () => (await call("GET", "/api/library?limit=2000", { session })).body;
const pastRetry = () => db().query("UPDATE sync_runs SET retry_at = now() - interval '1 minute' WHERE account_id = $1 AND retry_at IS NOT NULL", [accountId]);

describe("sync", () => {
  it("imports a multi-page library with lists, creating All read once", async () => {
    const first = await sync("start");
    expect(first.body.done).toBe(false);
    expect(first.body.run.phase).toBe("books");
    expect(first.body.run.fetched).toBe(100);
    const done = await runToEnd("continue");
    expect(done.done).toBe(true);
    expect(done.run.phase).toBe("done");
    expect(done.run.fetched).toBe(150);
    expect(done.lastSyncedAt).toBeTruthy();
    expect(stub.calls.filter((c) => c === "Library")).toHaveLength(2);

    const lib = await library();
    expect(lib.books).toHaveLength(150);
    expect(lib.books.map((b: { id: number }) => b.id)).toEqual(Array.from({ length: 150 }, (_, i) => i + 1));
    const byId = new Map(lib.books.map((b: { id: number; lists: number[] }) => [b.id, b]));
    expect((byId.get(1) as { lists: number[] }).lists).toEqual([1]);
    expect([...(byId.get(2) as { lists: number[] }).lists].sort()).toEqual([1, 2]);
    expect((byId.get(3) as { lists: number[] }).lists).toEqual([]);
    expect(lib.lists).toEqual([
      { id: 2, name: "Book club", booksCount: 1 },
      { id: 1, name: "Favorites", booksCount: 2 },
    ]);
    expect((await db().query("SELECT 1 FROM sync_stage")).rows).toHaveLength(0);

    await runToEnd("start");
    const shelves = (await call("GET", "/api/shelves", { session })).body.shelves;
    expect(shelves.filter((s: { name: string }) => s.name === "All read")).toHaveLength(1);
    expect(shelves[0].size).toBe(150);
    expect((await library()).books).toHaveLength(150);
  });

  it("handles a duplicated page without duplicating or skipping rows", async () => {
    await sync("start");
    const [a, b] = await Promise.all([syncPage(accountId, 42), syncPage(accountId, 42)]);
    expect([a.run?.phase, b.run?.phase]).toEqual(["lists", "lists"]);
    // Both calls really fetched the same second page; only one advanced the run.
    expect(stub.calls.filter((c) => c === "Library")).toHaveLength(3);
    const { rows } = await db().query<{ n: number }>("SELECT count(*)::int AS n FROM sync_stage WHERE kind = 'book'");
    expect(rows[0].n).toBe(150);
    expect(a.run?.fetched).toBe(150);
    const run = (await db().query<{ version: number; cursor: number }>("SELECT version, cursor FROM sync_runs")).rows[0];
    expect(run.version).toBe(2);
    expect(Number(run.cursor)).toBe(0);
    const done = await runToEnd("continue");
    expect(done.run.fetched).toBe(150);
    const lib = await library();
    expect(lib.books).toHaveLength(150);
    expect(new Set(lib.books.map((x: { id: number }) => x.id)).size).toBe(150);
  });

  it("a late failure from a concurrent call never fails a run another call advanced", async () => {
    await sync("start");
    await db().query("UPDATE sync_runs SET attempts = 5 WHERE account_id = $1", [accountId]);
    // The first Library request fails, but only after the second (successful) one has been applied.
    const inner = globalThis.fetch;
    let n = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/v1/graphql") && n++ === 0) {
        await new Promise((r) => setTimeout(r, 300));
        return new Response("{}", { status: 500 });
      }
      return inner(input, init);
    });
    await Promise.all([syncPage(accountId, 42), syncPage(accountId, 42)]);
    const run = (await db().query<{ phase: string; attempts: number }>("SELECT phase, attempts FROM sync_runs WHERE account_id = $1", [accountId])).rows[0];
    expect(run).toEqual({ phase: "lists", attempts: 0 });
    const done = await runToEnd("continue");
    expect(done.run.phase).toBe("done");
    expect((await library()).books).toHaveLength(150);
  });

  it("backs off on GraphQL errors and 429s, makes no call before retry_at, then resumes", async () => {
    stub.failures.push("graphql_error");
    const r1 = await sync("start");
    expect(r1.body.done).toBe(false);
    expect(r1.body.run.retry_at).toBeTruthy();
    expect(Date.parse(r1.body.run.retry_at)).toBeGreaterThan(Date.now());
    expect(r1.body.run.error).toMatch(/query error/);
    const status = await call("GET", "/api/sync", { session });
    expect(status.body.run.retry_at).toBe(r1.body.run.retry_at);

    const calls = stub.calls.length;
    const early = await sync("continue");
    expect(stub.calls.length).toBe(calls);
    expect(early.body.run.retry_at).toBe(r1.body.run.retry_at);

    await pastRetry();
    stub.failures.push("429");
    const r2 = await sync("continue");
    expect(stub.calls.length).toBe(calls + 1);
    const wait = Date.parse(r2.body.run.retry_at) - Date.now();
    expect(wait).toBeGreaterThan(2_000);
    expect(wait).toBeLessThan(10_000);
    expect(r2.body.run.error).toMatch(/rate limit/);

    await pastRetry();
    const done = await runToEnd("continue");
    expect(done.done).toBe(true);
    expect(done.run.phase).toBe("done");
    expect(done.run.error).toBeNull();
    expect((await library()).books).toHaveLength(150);
  });

  it("imports books with missing or oddly shaped JSON", async () => {
    const odd: RawUserBook = rawBook({ id: 500, title: "Odd" });
    odd.book = { ...odd.book!, cached_tags: null, cached_contributors: "Somebody", image: null, book_series: null };
    stub.books = [...many(3), odd];
    const done = await runToEnd();
    expect(done.run.phase).toBe("done");
    const lib = await library();
    expect(lib.books).toHaveLength(4);
    const b = lib.books.find((x: { id: number }) => x.id === 500);
    expect(b).toMatchObject({ title: "Odd", authors: [], genres: [], tags: [], image: null, series: [] });
  });

  it("removes missing books only after a complete sync, keeping rows and overrides", async () => {
    const X = 5;
    await runToEnd();
    const before = (await library()).books.find((b: { id: number }) => b.id === X);
    const patched = await call("PATCH", `/api/library/${X}`, { session, body: { revision: before.revision, patch: { form: "novella", labels: ["kept"] } } });
    expect(patched.status).toBe(200);

    // A sync without X that fails midway: X stays.
    stub.books = many(150, [X]);
    const first = await sync("start");
    expect(first.body.run.phase).toBe("books");
    expect(first.body.run.fetched).toBe(100);
    stub.failures.push("500", "500", "500", "500", "500", "500");
    let r = await sync("continue");
    for (let i = 0; i < 5; i++) {
      expect(r.body.run.phase).toBe("books");
      await pastRetry();
      r = await sync("continue");
    }
    expect(r.body.run.phase).toBe("failed");
    expect(r.body.done).toBe(true);
    expect(stub.failures).toEqual([]);
    const afterFail = (await db().query<{ removed_at: string | null }>("SELECT removed_at FROM library WHERE account_id = $1 AND book_id = $2", [accountId, X])).rows[0];
    expect(afterFail.removed_at).toBeNull();
    expect((await library()).books.filter((b: { removed: boolean }) => b.removed)).toHaveLength(0);

    // A complete sync without X marks it removed, never deletes it.
    const done = await runToEnd();
    expect(done.run.phase).toBe("done");
    const row = (await db().query<{ removed_at: string | null; overrides: unknown }>("SELECT removed_at, overrides FROM library WHERE account_id = $1 AND book_id = $2", [accountId, X])).rows[0];
    expect(row.removed_at).not.toBeNull();
    expect(row.overrides).toEqual({ form: "novella", labels: ["kept"] });
    const x = (await library()).books.find((b: { id: number }) => b.id === X);
    expect(x).toMatchObject({ removed: true, form: "novella", formSource: "override", labels: ["kept"] });
    expect((await library()).books.filter((b: { removed: boolean }) => b.removed)).toHaveLength(1);

    // It comes back if Hardcover returns it again.
    stub.books = many(150);
    await runToEnd();
    const back = (await db().query<{ removed_at: string | null; overrides: unknown }>("SELECT removed_at, overrides FROM library WHERE account_id = $1 AND book_id = $2", [accountId, X])).rows[0];
    expect(back.removed_at).toBeNull();
    expect(back.overrides).toEqual({ form: "novella", labels: ["kept"] });
  });
});
