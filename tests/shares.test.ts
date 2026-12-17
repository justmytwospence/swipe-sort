import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { call, freshDb, keyOf, seedAccount, sessionFor, testEnv } from "./support";
import { db } from "@/server/db";
import { resetConfigCache } from "@/server/config";
import { sha256 } from "@/server/crypto";
import { publicShelf } from "@/server/shares";
import { promoteMedia } from "@/server/library";
import { defaultConfig } from "@/domain/types";

const HC_ID = 987654321;
const options = { title: "My favourites", showQuestion: true, scope: { kind: "ranking" } };

let session: string;
let owner: string;
let shelf: string;

beforeEach(async () => {
  testEnv();
  const database = await freshDb();
  owner = await seedAccount(database, { hardcoverId: HC_ID });
  session = await sessionFor(database, owner);
  const r = await call("POST", "/api/shelves", { session, body: { name: "Rated", question: "Which book did you like more?", config: defaultConfig({ seed: { kind: "ratings" } }) } });
  expect(r.status).toBe(201);
  shelf = r.body.id;
});

const preview = (opts: Record<string, unknown> = options, s = session) => call("POST", `/api/shelves/${shelf}/share/preview`, { session: s, body: opts });
const publish = async (opts: Record<string, unknown> = options, extra: Record<string, unknown> = {}) => {
  const p = await preview(opts);
  expect(p.status).toBe(200);
  return call("POST", `/api/shelves/${shelf}/share`, { session, body: { options: opts, digest: p.body.digest, confirmed: true, ...extra } });
};
const tokenOf = (url: string) => url.split("/share/")[1];

describe("share preview", () => {
  it("contains only allowlisted fields and omits non-public books by default", async () => {
    const r = await preview();
    expect(r.status).toBe(200);
    const { payload } = r.body;
    expect(Object.keys(payload).sort()).toEqual(["entries", "publishedAt", "question", "scope", "title"]);
    expect(payload.question).toBe("Which book did you like more?");
    expect(payload.entries.length).toBeGreaterThan(0);
    for (const e of payload.entries) {
      expect(Object.keys(e).sort()).toEqual(["authors", "covers", "members", "rank", "tier", "title"]);
      for (const c of e.covers) expect(Object.keys(c).sort()).toEqual(["imageId", "url"]);
    }
    expect(payload.entries.map((e: { rank: number }) => e.rank)).toEqual(payload.entries.map((_: unknown, i: number) => i + 1));
    const text = JSON.stringify(payload);
    for (const forbidden of ["rating", "privacy", "rule", "lists", "userBookId", "user_id", "account", "username", "status", owner, `reader${HC_ID}`, String(HC_ID)]) {
      expect(text).not.toContain(forbidden);
    }
    expect(payload.entries.map((e: { title: string }) => e.title)).not.toContain("Exhalation");
    expect(r.body.omitted.nonPublic).toBe(1);

    const noQuestion = await preview({ ...options, showQuestion: false });
    expect(noQuestion.body.payload.question).toBeNull();

    const all = await preview({ ...options, includeNonPublic: true });
    expect(all.body.payload.entries.map((e: { title: string }) => e.title)).toContain("Exhalation");
    expect(all.body.omitted.nonPublic).toBe(0);
    expect(all.body.digest).not.toBe(r.body.digest);
  });
});

describe("publishing", () => {
  it("requires confirmation and a current preview digest", async () => {
    const p = await preview();
    const unconfirmed = await call("POST", `/api/shelves/${shelf}/share`, { session, body: { options, digest: p.body.digest } });
    expect(unconfirmed.status).toBe(422);
    const falsy = await call("POST", `/api/shelves/${shelf}/share`, { session, body: { options, digest: p.body.digest, confirmed: false } });
    expect(falsy.status).toBe(422);
    const s = await call("GET", `/api/shelves/${shelf}`, { session });
    const acted = await call("POST", `/api/shelves/${shelf}/actions`, {
      session,
      body: { actionId: randomUUID(), revision: s.body.shelf.revision, action: { t: "tier", keys: [keyOf(1)], tier: "S", before: null } },
    });
    expect(acted.status).toBe(200);
    const stale = await call("POST", `/api/shelves/${shelf}/share`, { session, body: { options, digest: p.body.digest, confirmed: true } });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe("stale_preview");
    expect((await db().query("SELECT 1 FROM shares")).rows).toHaveLength(0);
  });

  it("publishes a link whose token is stored only as a hash", async () => {
    const p = await preview();
    const r = await call("POST", `/api/shelves/${shelf}/share`, { session, body: { options, digest: p.body.digest, confirmed: true } });
    expect(r.status).toBe(200);
    expect(r.body.url).toMatch(/^http:\/\/localhost:3000\/share\/[A-Za-z0-9_-]{40,64}$/);
    const token = tokenOf(r.body.url);
    const pub = await publicShelf(token);
    expect(pub).not.toBeNull();
    expect({ ...pub, publishedAt: null }).toEqual({ ...p.body.payload, publishedAt: null });
    const { rows } = await db().query<{ digest: string }>("SELECT digest FROM shares");
    expect(rows[0].digest).not.toBe(token);
    expect(rows[0].digest).toBe(sha256(token));
    expect(JSON.stringify(rows)).not.toContain(token);
    const loaded = await call("GET", `/api/shelves/${shelf}`, { session });
    expect(loaded.body.share.options).toMatchObject({ title: "My favourites" });
  });

  it("updates the snapshot in place or replaces the link on request", async () => {
    const first = await publish();
    const token = tokenOf(first.body.url);
    const updated = await publish({ ...options, title: "Renamed" });
    expect(updated.status).toBe(200);
    expect(updated.body.url).toBeNull();
    expect((await publicShelf(token))!.title).toBe("Renamed");
    const replaced = await publish({ ...options, title: "Renamed" }, { replaceLink: true });
    expect(replaced.status).toBe(200);
    const fresh = tokenOf(replaced.body.url);
    expect(fresh).not.toBe(token);
    expect(await publicShelf(token)).toBeNull();
    expect((await publicShelf(fresh))!.title).toBe("Renamed");
  });

  it("revokes on delete, hides unknown tokens and goes away with the shelf", async () => {
    const token = tokenOf((await publish()).body.url);
    expect(await publicShelf(token)).not.toBeNull();
    const del = await call("DELETE", `/api/shelves/${shelf}/share`, { session });
    expect(del.status).toBe(200);
    expect(await publicShelf(token)).toBeNull();
    expect(await publicShelf("x".repeat(43))).toBeNull();
    expect(await publicShelf("not a token")).toBeNull();

    const again = tokenOf((await publish()).body.url);
    expect(await publicShelf(again)).not.toBeNull();
    expect((await call("DELETE", `/api/shelves/${shelf}`, { session })).status).toBe(200);
    expect(await publicShelf(again)).toBeNull();
    expect((await db().query("SELECT 1 FROM shares")).rows).toHaveLength(0);
  });

  it("drops blocked covers at render", async () => {
    const token = tokenOf((await publish()).body.url);
    const before = (await publicShelf(token))!;
    const target = before.entries[0];
    expect(target.covers).toHaveLength(1);
    await db().query("INSERT INTO cover_blocks(image_id) VALUES ($1)", [target.covers[0].imageId]);
    const after = (await publicShelf(token))!;
    expect(after.entries[0].covers).toEqual([]);
    expect(after.entries[0].title).toBe(target.title);
    expect(after.entries.slice(1)).toEqual(before.entries.slice(1));
  });

  it("isolates tenants", async () => {
    const token = tokenOf((await publish()).body.url);
    const p = await preview();
    const other = await seedAccount(db());
    const otherSession = await sessionFor(db(), other);
    expect((await preview(options, otherSession)).status).toBe(404);
    const pub = await call("POST", `/api/shelves/${shelf}/share`, { session: otherSession, body: { options, digest: p.body.digest, confirmed: true } });
    expect(pub.status).toBe(404);
    const del = await call("DELETE", `/api/shelves/${shelf}/share`, { session: otherSession });
    expect(del.status).toBe(404);
    expect(await publicShelf(token)).not.toBeNull();
  });

  it("refuses movie, TV and imported piles server-side while book links keep working", async () => {
    const token = tokenOf((await publish()).body.url);
    await db().transaction((tx) => promoteMedia(tx, owner, "trakt", "movie", [{ externalKey: "1", data: { title: "Arrival" } }, { externalKey: "2", data: { title: "Heat" } }]));
    const movies = await call("POST", "/api/shelves", { session, body: { name: "Movies", question: "Which movie did you like more?", config: defaultConfig({ unit: "movie" }) } });
    expect(movies.status).toBe(201);
    const p = await call("POST", `/api/shelves/${movies.body.id}/share/preview`, { session, body: options });
    expect(p.status).toBe(422);
    expect(p.body.error).toBe("share_unsupported");
    const pub = await call("POST", `/api/shelves/${movies.body.id}/share`, { session, body: { options, digest: "d".repeat(64), confirmed: true } });
    expect(pub.status).toBe(422);
    expect((await db().query("SELECT 1 FROM shares WHERE shelf_id = $1", [movies.body.id])).rows).toHaveLength(0);
    expect(await publicShelf(token)).not.toBeNull();
  });

  it("is disabled without a takedown contact", async () => {
    const p = await preview();
    delete process.env.TAKEDOWN_EMAIL;
    resetConfigCache();
    const me = await call("GET", "/api/me", { session });
    expect(me.body.publishing).toBe(false);
    const r = await call("POST", `/api/shelves/${shelf}/share`, { session, body: { options, digest: p.body.digest, confirmed: true } });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe("publishing_disabled");
    expect((await db().query("SELECT 1 FROM shares")).rows).toHaveLength(0);
  });
});
