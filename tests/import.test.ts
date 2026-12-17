import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { call, freshDb, ORIGIN, seedAccount, sessionFor, testEnv } from "./support";
import { db, setDatabase, type Database, type Queryable } from "@/server/db";
import { IMPORT_MAX_BODY_BYTES, IMPORT_MAX_ROWS, ImportRequest, importImageUrl, importRowError } from "@/domain/import";
import { defaultConfig, type ShelfConfig } from "@/domain/types";
import type { MediaItem } from "@/domain/media";

const rows = (n: number, f: (i: number) => Record<string, string> = (i) => ({ name: `Album ${i}` })) => Array.from({ length: n }, (_, i) => f(i));
const req = (over: Record<string, unknown> = {}) => ({ importId: randomUUID(), name: "Albums", question: "Which do you prefer?", rows: rows(3), ...over });

// ---------------------------------------------------------------------------
// Shared schema
// ---------------------------------------------------------------------------

describe("import schema and limits", () => {
  const ok = (r: unknown) => ImportRequest.safeParse(r).success;

  it("accepts 2–5000 mapped rows with a name and optional subtitle and image", () => {
    expect(ok(req({ rows: rows(2) }))).toBe(true);
    expect(ok(req({ rows: rows(IMPORT_MAX_ROWS) }))).toBe(true);
    expect(ok(req({ rows: rows(1) }))).toBe(false);
    expect(ok(req({ rows: rows(IMPORT_MAX_ROWS + 1) }))).toBe(false);
    expect(ok(req({ rows: [{ name: "A", subtitle: "Artist", imageUrl: "https://img.example.com/a.jpg" }, { name: "B", subtitle: "", imageUrl: "" }] }))).toBe(true);
  });

  it("bounds every field and refuses anything unmapped", () => {
    const two = (row: Record<string, unknown>) => req({ rows: [row, { name: "Other" }] });
    expect(ok(two({ name: "x".repeat(200) }))).toBe(true);
    expect(ok(two({ name: "x".repeat(201) }))).toBe(false);
    expect(ok(two({ name: "   " }))).toBe(false);
    expect(ok(two({ name: "A", subtitle: "s".repeat(201) }))).toBe(false);
    expect(ok(two({ name: "A", imageUrl: `https://img.example.com/${"a".repeat(1000)}` }))).toBe(true);
    expect(ok(two({ name: "A", imageUrl: `https://img.example.com/${"a".repeat(1010)}` }))).toBe(false);
    expect(ok(two({ name: "A", imageUrl: "http://img.example.com/a.jpg" }))).toBe(false);
    expect(ok(two({ name: "A", imageUrl: "https://user:pw@img.example.com/a.jpg" }))).toBe(false);
    expect(ok(two({ name: "A", imageUrl: "javascript:alert(1)" }))).toBe(false);
    expect(ok(two({ name: "A", notes: "unmapped" }))).toBe(false);
    expect(ok({ ...req(), extra: 1 })).toBe(false);
    expect(ok(req({ importId: "not-a-uuid" }))).toBe(false);
    expect(ok(req({ name: "" }))).toBe(false);
    expect(ok(req({ name: "x".repeat(81) }))).toBe(false);
    expect(ok(req({ question: "?" }))).toBe(false);
  });

  it("explains row problems one row at a time", () => {
    expect(importRowError({ name: "A" })).toBeNull();
    expect(importRowError({ name: " " })).toMatch(/Name is missing/);
    expect(importRowError({ name: "A", imageUrl: "http://x.test/a.png" })).toMatch(/https/);
    expect(importRowError({ name: "A", imageUrl: "" })).toBeNull();
    expect(importImageUrl(" https://img.example.com/a b.jpg")).toBeNull();
    expect(importImageUrl("https://img.example.com/a.jpg")).toBe("https://img.example.com/a.jpg");
  });
});

// ---------------------------------------------------------------------------
// POST /api/imports
// ---------------------------------------------------------------------------

describe("file imports", () => {
  let owner: string;
  let session: string;
  let base: Database;
  beforeEach(async () => {
    testEnv();
    base = await freshDb();
    owner = await seedAccount(base);
    session = await sessionFor(base, owner);
  });

  const post = (body: unknown, s = session) => call("POST", "/api/imports", { session: s, body });
  const counts = async () => {
    const one = async (sql: string) => (await db().query<{ n: number }>(sql, [owner])).rows[0].n;
    return {
      imports: await one("SELECT count(*)::int AS n FROM imports WHERE account_id = $1"),
      items: await one("SELECT count(*)::int AS n FROM media_items WHERE account_id = $1"),
      shelves: await one("SELECT count(*)::int AS n FROM shelves WHERE account_id = $1"),
      revision: await one("SELECT library_revision AS n FROM accounts WHERE id = $1"),
    };
  };

  it("creates a private frozen item pile with every mapped row, duplicates included", async () => {
    const body = req({
      name: " Albums ",
      rows: [
        { name: "Blue", subtitle: "Joni Mitchell", imageUrl: "https://img.example.com/blue.jpg" },
        { name: "Blue", subtitle: "Weezer" },
        { name: "Kid A", subtitle: "", imageUrl: "" },
      ],
    });
    const before = await counts();
    const r = await post(body);
    expect(r.status).toBe(201);
    expect(Object.keys(r.body)).toEqual(["id"]);
    const after = await counts();
    expect(after).toEqual({ imports: 1, items: 3, shelves: before.shelves + 1, revision: before.revision + 1 });

    const pile = await call("GET", `/api/shelves/${r.body.id}`, { session });
    expect(pile.status).toBe(200);
    expect(pile.body.unit).toBe("item");
    expect(pile.body.shelf.name).toBe("Albums");
    expect(pile.body.shelf.config).toMatchObject({ unit: "item", importId: body.importId, membership: { mode: "frozen" } });
    expect(pile.body.entities).toHaveLength(3);
    expect(pile.body.entities.every((e: { key: string; kind: string }) => /^m:\d+$/.test(e.key) && e.kind === "item")).toBe(true);
    const items = pile.body.items as MediaItem[];
    expect(items.map((i) => [i.title, i.subtitle, i.image?.url ?? null])).toEqual([
      ["Blue", ["Joni Mitchell"], "https://img.example.com/blue.jpg"],
      ["Blue", ["Weezer"], null],
      ["Kid A", [], null],
    ]);
    expect(items.every((i) => i.source === "import" && i.importId === body.importId && i.unit === "item")).toBe(true);
    // Item keys exist from the start.
    expect((await db().query("SELECT key FROM entities WHERE shelf_id = $1", [r.body.id])).rows).toHaveLength(3);

    const lib = await call("GET", `/api/library?unit=item&importId=${body.importId}`, { session });
    expect(lib.body.items.map((i: MediaItem) => i.title)).toEqual(["Blue", "Blue", "Kid A"]);
    const summary = (await call("GET", "/api/shelves", { session })).body.shelves.find((s: { id: string }) => s.id === r.body.id);
    expect(summary).toMatchObject({ unit: "item", importId: body.importId, size: 3 });
  });

  it("is idempotent per import id: a retry returns the same pile and adds nothing", async () => {
    const body = req();
    const first = await post(body);
    const snapshot = await counts();
    const retry = await post({ ...body, name: "Renamed", rows: rows(4) });
    expect(retry.status).toBe(200);
    expect(retry.body.id).toBe(first.body.id);
    expect(await counts()).toEqual(snapshot);
  });

  it("keeps import ids owner-scoped", async () => {
    const body = req();
    const mine = await post(body);
    const other = await seedAccount(db());
    const otherSession = await sessionFor(db(), other);
    const theirs = await post(body, otherSession);
    expect(theirs.status).toBe(409);
    expect(JSON.stringify(theirs.body)).not.toContain(mine.body.id);
    expect((await call("GET", `/api/library?unit=item&importId=${body.importId}`, { session: otherSession })).body.items).toEqual([]);
    expect((await call("GET", "/api/library?unit=item", { session: otherSession })).body.items).toEqual([]);
    expect((await call("GET", `/api/shelves/${mine.body.id}`, { session: otherSession })).status).toBe(404);
    const borrow = await call("POST", "/api/shelves", { session: otherSession, body: { name: "Borrow", question: "Which do you prefer?", config: defaultConfig({ unit: "item", importId: body.importId }) } });
    expect(borrow.status).toBe(422);
    expect(borrow.body.error).toBe("invalid_import");
    expect((await call("POST", "/api/imports", { body: req() })).status).toBe(401);
  });

  it("rejects invalid payloads without writing anything", async () => {
    const before = await counts();
    for (const body of [req({ rows: rows(1) }), req({ rows: [{ name: "A" }, { name: "" }] }), req({ rows: [{ name: "A", imageUrl: "http://x.test/a.png" }, { name: "B" }] }), { ...req(), raw: "file" }]) {
      const r = await post(body);
      expect(r.status).toBe(422);
    }
    expect(await counts()).toEqual(before);
  });

  it("allows 4 MiB on this route only, counting streamed bytes", async () => {
    // Near the 4 MiB limit: accepted here, far over the default 256 KiB elsewhere.
    const big = req({ rows: rows(4000, (i) => ({ name: `${i} ${"x".repeat(190)}`, subtitle: "s".repeat(200), imageUrl: `https://img.example.com/${"p".repeat(500)}` })) });
    const size = new TextEncoder().encode(JSON.stringify(big)).byteLength;
    expect(size).toBeGreaterThan(256 * 1024);
    expect(size).toBeLessThan(IMPORT_MAX_BODY_BYTES);
    expect((await post(big)).status).toBe(201);
    const tooBig = req({ rows: rows(5000, (i) => ({ name: `${i} ${"x".repeat(190)}`, subtitle: "s".repeat(200), imageUrl: `https://img.example.com/${"p".repeat(1000)}` })) });
    expect(new TextEncoder().encode(JSON.stringify(tooBig)).byteLength).toBeGreaterThan(IMPORT_MAX_BODY_BYTES);
    const r = await post(tooBig);
    expect(r.status).toBe(413);
    // Multibyte text counts in bytes, not characters, and other routes keep their limit.
    const shelf = await call("POST", "/api/shelves", { session, body: { name: "Big", question: "Which do you prefer?", config: defaultConfig(), pad: "é".repeat(140 * 1024) } });
    expect(shelf.status).toBe(413);
    // No content-length header at all: the stream is still cut off.
    const { dispatch } = await import("@/server/routes");
    const chunk = new TextEncoder().encode("x".repeat(1024 * 1024));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent++ < 6) c.enqueue(chunk);
        else c.close();
      },
    });
    const streamed = new Request(`${ORIGIN}/api/imports`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, cookie: `bs_session=${session}` }, body: stream, duplex: "half" } as RequestInit);
    const res = await dispatch(streamed, ["imports"]);
    expect(res.status).toBe(413);
    expect(sent).toBeLessThan(7);
  });

  it("rolls back every row when any step fails, and a retry then succeeds", async () => {
    const body = req();
    const before = await counts();
    // Fail the pile insert inside the import transaction.
    const failing: Database = {
      query: base.query.bind(base),
      transaction: (fn) => base.transaction((tx) => fn({ query: (sql: string, params?: unknown[]) => (/INSERT INTO shelves/.test(sql) ? Promise.reject(new Error("boom")) : tx.query(sql, params)) } as Queryable)),
      end: () => Promise.resolve(),
    };
    setDatabase(failing);
    const r = await post(body);
    setDatabase(base);
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain("Album");
    expect(await counts()).toEqual(before);
    const retry = await post(body);
    expect(retry.status).toBe(201);
  });

  it("deletes imported rows with the last pile that refers to them", async () => {
    const body = req();
    const first = await post(body);
    const config = (await call("GET", `/api/shelves/${first.body.id}`, { session })).body.shelf.config as ShelfConfig;
    const dup = await call("POST", "/api/shelves", { session, body: { name: "Copy", question: "Which do you prefer?", config: { ...config, membership: { mode: "live" } } } });
    expect(dup.status).toBe(201);
    expect((await call("GET", `/api/shelves/${dup.body.id}`, { session })).body.entities).toHaveLength(3);

    expect((await call("DELETE", `/api/shelves/${first.body.id}`, { session })).status).toBe(200);
    expect((await counts()).items).toBe(3);
    const before = await counts();
    expect((await call("DELETE", `/api/shelves/${dup.body.id}`, { session })).status).toBe(200);
    const after = await counts();
    expect(after.items).toBe(0);
    expect(after.imports).toBe(0);
    expect(after.revision).toBe(before.revision + 1);
  });

  it("keeps the unit and import fixed and refuses rules on imported items", async () => {
    const first = await post(req());
    const s = await call("GET", `/api/shelves/${first.body.id}`, { session });
    const config = s.body.shelf.config as ShelfConfig;
    const patch = (c: ShelfConfig) => call("PATCH", `/api/shelves/${first.body.id}`, { session, body: { revision: s.body.shelf.revision, config: c } });
    const other = await post(req());
    const otherImport = (await call("GET", `/api/shelves/${other.body.id}`, { session })).body.shelf.config.importId;
    expect((await patch({ ...config, importId: otherImport })).body.error).toBe("immutable_unit");
    expect((await patch({ ...config, unit: "movie", importId: undefined })).body.error).toBe("immutable_unit");
    expect((await patch({ ...config, rule: { kind: "group", mode: "all", children: [{ field: "genre", op: "any", values: ["Rock"] }] } })).body.error).toBe("invalid_rule");
    const ids = (config.membership as { bookIds: number[] }).bookIds;
    expect((await patch({ ...config, omit: [ids[0]] })).status).toBe(200);
    expect((await call("GET", `/api/shelves/${first.body.id}`, { session })).body.entities).toHaveLength(2);
    // Another import's rows are not members of this pile.
    const otherIds = (await call("GET", `/api/shelves/${other.body.id}`, { session })).body.shelf.config.membership.bookIds as number[];
    const s2 = await call("GET", `/api/shelves/${first.body.id}`, { session });
    expect((await call("PATCH", `/api/shelves/${first.body.id}`, { session, body: { revision: s2.body.shelf.revision, config: { ...config, include: [otherIds[0]] } } })).body.error).toBe("invalid_members");
  });

  it("does not publish imported piles", async () => {
    const first = await post(req());
    const r = await call("POST", `/api/shelves/${first.body.id}/share/preview`, { session, body: { title: "Mine", showQuestion: false, scope: { kind: "ranking" } } });
    expect(r.status).toBe(422);
    expect(r.body.error).toBe("share_unsupported");
  });
});
