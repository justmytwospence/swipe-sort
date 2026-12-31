// Updating an imported pile from a newer file: items are matched by key, and what you decided stays.
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { describePlan, planRefresh, type StoredRow } from "@/domain/importRefresh";
import { db } from "@/server/db";
import { call, freshDb, seedAccount, sessionFor, testEnv } from "./support";

const key = (n: string) => `key-${n}`.padEnd(16, "_");
const row = (n: string, name = n, subtitle?: string) => ({ key: key(n), name, ...(subtitle ? { subtitle } : {}) });

describe("planRefresh", () => {
  const stored = (id: number, n: string | null, name: string, removed = false): StoredRow => ({ id, key: n && key(n), name, subtitle: null, image: null, removed });

  it("matches by key only: a new order changes nothing, a new name is a rename", () => {
    const plan = planRefresh([stored(1, "a", "A"), stored(2, "b", "B"), stored(3, "c", "C", true)], [row("c", "C"), row("b", "B2"), row("a", "A"), row("d", "A")]);
    if (typeof plan === "string") throw new Error(plan);
    expect(describePlan(plan)).toEqual({ added: [{ name: "A", subtitle: null }], renamed: [{ from: { name: "B", subtitle: null }, to: { name: "B2", subtitle: null } }], removed: [], returning: [{ name: "C", subtitle: null }], unchanged: 1, detailed: 0 });
  });

  it("refuses a file that matches nothing, and links that don't fit", () => {
    const old = [stored(1, "a", "A"), stored(2, null, "B")];
    expect(planRefresh(old, [row("x"), row("y")])).toBe("nothing_matches");
    // The same names aren't enough without a link.
    expect(planRefresh([stored(1, null, "A"), stored(2, null, "B")], [row("a", "A"), row("b", "B")])).toBe("nothing_matches");
    expect(planRefresh(old, [row("a"), row("b")], [{ id: 9, key: key("a") }])).toBe("unknown_row");
    expect(planRefresh(old, [row("a"), row("b")], [{ id: 1, key: key("a") }, { id: 2, key: key("a") }])).toBe("duplicate_key");
  });
});

describe("the import API", () => {
  let owner: string;
  let session: string;
  let other: string;
  beforeEach(async () => {
    testEnv();
    const base = await freshDb();
    owner = await seedAccount(base);
    session = await sessionFor(base, owner);
    other = await sessionFor(base, await seedAccount(base, { hardcoverId: 77 }));
  });

  const make = async (rows: object[], extra: object = {}) => {
    const importId = randomUUID();
    const r = await call("POST", "/api/imports", { session, body: { importId, name: "League", question: "Which do you prefer?", rows, ...extra } });
    expect(r.status).toBe(201);
    return { importId, pile: r.body.id as string };
  };
  const get = async (pile: string) => (await call("GET", `/api/shelves/${pile}`, { session })).body;
  const act = async (pile: string, action: unknown) => call("POST", `/api/shelves/${pile}/actions`, { session, body: { actionId: randomUUID(), revision: (await get(pile)).shelf.revision, action } });
  const preview = (importId: string, body: object, s = session) => call("POST", `/api/imports/${importId}/preview`, { session: s, body });
  const refresh = async (importId: string, body: object) => {
    const p = await preview(importId, body);
    expect(p.status).toBe(200);
    return call("POST", `/api/imports/${importId}/refresh`, { session, body: { ...body, digest: p.body.digest, requestId: randomUUID() } });
  };
  /** Name of an entity by key, and the key by name. */
  const names = (s: { entities: { key: string; name: string }[] }) => new Map(s.entities.map((e) => [e.name, e.key]));

  it("gives rows all keys or none, and none twice", async () => {
    const post = (rows: object[]) => call("POST", "/api/imports", { session, body: { importId: randomUUID(), name: "X", question: "Which?", rows } });
    expect((await post([row("a"), { name: "B" }])).status).toBe(422);
    const twice = await post([row("a"), row("a", "B")]);
    expect(twice.status).toBe(422);
    expect(JSON.stringify(twice.body)).toContain("Row 2 repeats another row's key.");
    expect((await db().query<{ n: number }>("SELECT count(*)::int AS n FROM imports")).rows[0].n).toBe(0);
  });

  it("keeps comparisons, tiers and exclusions through a rename, a reorder, a removal and a return", async () => {
    const { importId, pile } = await make([row("a", "Alpha"), row("b", "Beta"), row("c", "Gamma"), row("d", "Delta")]);
    const s0 = await get(pile);
    const k = names(s0);
    const p = s0.round.prompt;
    await act(pile, { t: "judge", a: p.a, b: p.b, r: "a" });
    await act(pile, { t: "tier", keys: [k.get("Gamma")], tier: "S", before: null });

    const next = [row("d", "Delta"), row("a", "Alpha Prime"), row("b", "Beta"), row("e", "Epsilon")];
    const seen = await preview(importId, { pile, rows: next });
    expect(seen.body).toMatchObject({ added: [{ name: "Epsilon" }], renamed: [{ from: { name: "Alpha" }, to: { name: "Alpha Prime" } }], removed: [{ name: "Gamma" }], returning: [], unchanged: 2, otherPiles: 0 });
    expect((await get(pile)).entities).toHaveLength(4);
    expect((await refresh(importId, { pile, rows: next })).status).toBe(200);

    const s1 = await get(pile);
    expect(names(s1).get("Alpha Prime")).toBe(k.get("Alpha"));
    expect([...names(s1).keys()].sort()).toEqual(["Alpha Prime", "Beta", "Delta", "Epsilon"]);
    expect(s1.events.map((e: { action: { t: string } }) => e.action.t)).toEqual(["judge", "tier"]);
    expect(s1.suspended).toContain(k.get("Gamma"));

    expect((await refresh(importId, { pile, rows: [...next, row("c", "Gamma")] })).status).toBe(200);
    const s2 = await get(pile);
    expect(names(s2).get("Gamma")).toBe(k.get("Gamma"));
    expect(s2.entities).toHaveLength(5);
  });

  it("applies one confirmed preview once", async () => {
    const { importId, pile } = await make([row("a"), row("b")]);
    const rows = [row("a"), row("b"), row("c")];
    const { digest } = (await preview(importId, { pile, rows })).body;
    const send = (body: object) => call("POST", `/api/imports/${importId}/refresh`, { session, body: { pile, rows, digest, ...body } });
    expect((await send({})).status).toBe(422);
    const requestId = randomUUID();
    const first = await send({ requestId });
    expect(first.status).toBe(200);
    expect((await send({ requestId })).body).toEqual(first.body);
    expect((await get(pile)).entities).toHaveLength(3);
    // The preview is of a state that has gone, and so is one of another file.
    expect((await send({ requestId: randomUUID() })).body.error).toBe("stale_preview");
    const other = await send({ requestId: randomUUID(), rows: [row("a"), row("z")] });
    expect(other.body.error).toBe("stale_preview");
    expect((await get(pile)).entities).toHaveLength(3);
  });

  it("belongs to its owner and its pile", async () => {
    const a = await make([row("a"), row("b")]);
    const b = await make([row("a"), row("b")]);
    const rows = [row("a"), row("c")];
    expect((await preview(a.importId, { pile: a.pile, rows }, other)).status).toBe(404);
    expect((await call("GET", `/api/imports/${a.importId}`, { session: other })).status).toBe(404);
    expect((await preview(a.importId, { pile: b.pile, rows })).status).toBe(404);
  });

  it("asks before changing a past season", async () => {
    const { importId, pile } = await make([row("a"), row("b")], { historical: true, adapter: "teams" });
    expect((await call("GET", `/api/imports/${importId}`, { session })).body).toMatchObject({ adapter: "teams", historical: true, keyed: true, revision: 0 });
    const rows = [row("a"), row("c")];
    const refused = await refresh(importId, { pile, rows });
    expect([refused.status, refused.body.error]).toEqual([409, "historical"]);
    expect((await refresh(importId, { pile, rows, confirmHistorical: true })).status).toBe(200);
  });

  it("matches rows without keys by the links you confirm, which then replace every old key", async () => {
    const { importId, pile } = await make([{ name: "One" }, { name: "Two" }, { name: "Two" }]);
    const k = (await get(pile)).entities.map((e: { key: string }) => e.key);
    const info = (await call("GET", `/api/imports/${importId}`, { session })).body;
    expect(info.keyed).toBe(false);
    expect(info.rows.map((r: { name: string }) => r.name)).toEqual(["One", "Two", "Two"]);
    const rows = [row("x", "Uno"), row("y", "Two")];
    expect((await preview(importId, { pile, rows })).body.error).toBe("nothing_matches");
    const links = [{ id: info.rows[0].id, key: key("x") }, { id: info.rows[2].id, key: key("y") }];
    expect((await refresh(importId, { pile, rows, links })).status).toBe(200);
    expect((await get(pile)).entities.map((e: { key: string; name: string }) => [e.key, e.name]).sort()).toEqual([[k[0], "Uno"], [k[2], "Two"]].sort());
    // Keyed now, so the next one needs no help.
    expect((await preview(importId, { pile, rows: [row("y", "Two"), row("x", "Uno"), row("z")] })).body).toMatchObject({ added: [{ name: "z" }], renamed: [], removed: [], unchanged: 2 });
    // A lost secret: the same rows under other keys, linked again.
    const again = [row("p", "Uno"), row("q", "Two")];
    expect((await refresh(importId, { pile, rows: again, links: [{ id: info.rows[0].id, key: key("p") }, { id: info.rows[2].id, key: key("q") }] })).status).toBe(200);
    expect((await get(pile)).entities.map((e: { key: string }) => e.key).sort()).toEqual([k[0], k[2]].sort());
  });

  it("leaves another pile of the same import exactly as it was", async () => {
    const { importId, pile } = await make([row("a", "Alpha"), row("b", "Beta"), row("c", "Gamma")]);
    const config = (await get(pile)).shelf.config;
    const copy = (await call("POST", "/api/shelves", { session, body: { name: "Copy", question: "Which do you prefer?", config } })).body.id as string;
    const p = (await get(copy)).round.prompt;
    await act(copy, { t: "judge", a: p.a, b: p.b, r: "b" });
    const k = names(await get(copy));
    await act(copy, { t: "tier", keys: [k.get("Gamma"), k.get("Alpha")], tier: "B", before: null });
    await act(copy, { t: "place", keys: [k.get("Beta")], position: 1 });
    await act(copy, { t: "exclude", keys: [k.get("Alpha")] });
    const shape = (s: { entities: { key: string; name: string }[]; events: { action: unknown }[]; projection: { order: string[] } }) => {
      const byKey = new Map(s.entities.map((e) => [e.key, e.name]));
      return JSON.parse(JSON.stringify({ names: s.entities.map((e) => e.name), events: s.events.map((e) => e.action), order: s.projection.order }), (key, v) => (typeof v === "string" ? byKey.get(v) ?? v : v && typeof v === "object" && !Array.isArray(v) && key === "targets" ? Object.fromEntries(Object.entries(v).map(([x, y]) => [byKey.get(x), y])) : v));
    };
    const before = shape(await get(copy));

    const rows = [row("a", "Alpha 2"), row("b", "Beta")];
    expect((await preview(importId, { pile, rows })).body.otherPiles).toBe(1);
    const done = await refresh(importId, { pile, rows });
    expect(done.body.copies).toHaveLength(1);
    const s = await get(copy);
    expect(shape(s)).toEqual(before);
    expect(s.shelf.config.importId).toBe(done.body.copies[0]);
    expect((await get(pile)).entities.map((e: { name: string }) => e.name)).toEqual(["Alpha 2", "Beta"]);
    // Its own now: it can be updated, and deleting it leaves the first alone.
    expect((await refresh(done.body.copies[0], { pile: copy, rows: [...rows, row("c", "Gamma 2")] })).status).toBe(200);
    expect((await call("DELETE", `/api/shelves/${copy}`, { session })).status).toBeLessThan(300);
    expect((await get(pile)).entities).toHaveLength(2);
    expect((await db().query<{ n: number }>("SELECT count(*)::int AS n FROM imports")).rows[0].n).toBe(1);
  });
});
