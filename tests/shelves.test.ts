import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { call, freshDb, keyOf, LIBRARY, seedAccount, sessionFor, testEnv } from "./support";
import { defaultConfig, type RuleGroup, type ShelfConfig } from "@/domain/types";
import { resolve } from "@/domain/rules";
import { group } from "@/domain/entities";
import { effective, normalize } from "@/domain/library";
import { rawBook } from "./support";
import { ensureAllRead } from "@/server/shelves";

const fictionRule: RuleGroup = { kind: "group", mode: "all", children: [{ field: "classification", op: "in", values: ["fiction"] }, { field: "status", op: "in", values: [3] }] };
const novellaRule: RuleGroup = { kind: "group", mode: "all", children: [{ field: "form", op: "in", values: ["novella"] }] };

const books = LIBRARY.map((b) => effective(normalize(rawBook(b))!, null, [], false));

describe("rules and grouping", () => {
  it("classifies forms without assuming generic Book is a novel", () => {
    const byId = new Map(books.map((b) => [b.id, b]));
    expect(byId.get(1)!.form).toBe("unknown");
    expect(byId.get(3)!.form).toBe("novella");
    expect(byId.get(7)!.form).toBe("collection");
    expect(byId.get(1)!.classification).toBe("fiction");
    expect(byId.get(6)!.classification).toBe("nonfiction");
    expect(byId.get(9)!.classification).toBe("unknown");
  });

  it("nested all/any/not groups with nulls only matching explicit unknown tests", () => {
    const rule: RuleGroup = {
      kind: "group",
      mode: "all",
      children: [
        { kind: "group", mode: "any", children: [{ field: "genre", op: "any", values: ["fantasy"] }, { field: "form", op: "in", values: ["novella"] }] },
        { kind: "group", mode: "not", children: [{ field: "seriesShape", op: "inSeries" }] },
      ],
    };
    expect(resolve(defaultConfig({ rule }), books).members.map((b) => b.id)).toEqual([5, 8]);
    const ratingUnknown = resolve(defaultConfig({ rule: { kind: "group", mode: "all", children: [{ field: "rating", op: "unknown" }] } }), books).members.map((b) => b.id);
    expect(ratingUnknown).toEqual([9, 10]);
    const ranged = resolve(defaultConfig({ rule: { kind: "group", mode: "all", children: [{ field: "rating", op: "range", min: 4.5 }] } }), books).members.map((b) => b.id);
    expect(ranged).toEqual([1, 2, 7, 8]);
  });

  it("manual include beats rules, omit beats include", () => {
    const cfg = defaultConfig({ rule: novellaRule, include: [1, 6], omit: [3, 6] });
    const m = resolve(cfg, books);
    expect(m.members.map((b) => b.id)).toEqual([1, 4, 5]);
    expect(m.omitted).toEqual([3]);
  });

  it("frozen membership marks missing books unavailable", () => {
    const m = resolve(defaultConfig({ membership: { mode: "frozen", bookIds: [1, 2, 999] } }), books);
    expect(m.members.map((b) => b.id)).toEqual([1, 2]);
    expect(m.unavailable).toEqual([999]);
  });

  it("groups series only when two or more members match, never counting a volume twice", () => {
    const cfg = defaultConfig({ grouping: { series: "group", seriesOverrides: {}, seriesChoice: {}, custom: [] } });
    const g = group(resolve(cfg, books).members, cfg.grouping);
    const series = g.entities.find((e) => e.key === "s:900")!;
    expect(series.bookIds).toEqual([3, 4]);
    expect(g.entities.flatMap((e) => e.bookIds).length).toBe(new Set(g.entities.flatMap((e) => e.bookIds)).size);
    const onlyOne = group(books.filter((b) => b.id !== 4), cfg.grouping);
    expect(onlyOne.entities.some((e) => e.key === "b:3")).toBe(true);
    const split = group(books, { ...cfg.grouping, seriesOverrides: { "900": "individual" } });
    expect(split.entities.some((e) => e.key === "s:900")).toBe(false);
    const custom = group(books, { ...cfg.grouping, custom: [{ id: "00000000-0000-4000-8000-000000000001", name: "Le Guin & Herbert", bookIds: [1, 2] }] });
    expect(custom.entities.find((e) => e.key.startsWith("g:"))!.bookIds).toEqual([1, 2]);
  });
});

describe("shelves API", () => {
  let session: string;
  let owner: string;
  beforeEach(async () => {
    testEnv();
    const database = await freshDb();
    owner = await seedAccount(database);
    session = await sessionFor(database, owner);
  });

  const create = async (name: string, rule: RuleGroup, extra: Partial<ShelfConfig> = {}) => {
    const r = await call("POST", "/api/shelves", { session, body: { name, question: "Which book did you like more?", config: defaultConfig({ rule, ...extra }) } });
    expect(r.status).toBe(201);
    return r.body.id as string;
  };
  const act = async (shelf: string, action: unknown, extra: Record<string, unknown> = {}) => {
    const s = await call("GET", `/api/shelves/${shelf}`, { session });
    return call("POST", `/api/shelves/${shelf}/actions`, { session, body: { actionId: randomUUID(), revision: s.body.shelf.revision, action, ...extra } });
  };
  const judgeCurrent = async (shelf: string, winner: number) => {
    const s = await call("GET", `/api/shelves/${shelf}`, { session });
    const p = s.body.round.prompt;
    return call("POST", `/api/shelves/${shelf}/actions`, {
      session,
      body: { actionId: randomUUID(), revision: s.body.shelf.revision, action: { t: "judge", a: p.a, b: p.b, r: p.a === keyOf(winner) ? "a" : "b" } },
    });
  };

  it("a round within a tier asks only that tier's items, learns for the whole pile, and keeps the letters", async () => {
    const fiction = await create("Tiered", fictionRule);
    const rejected = await call("POST", `/api/shelves/${fiction}/round`, { session, body: { goal: "continue", compareTier: "A", fresh: true } });
    expect(rejected.status).toBe(422);
    expect(rejected.body.message).toBe("Assign at least two items to this tier to compare.");
    expect((await call("POST", `/api/shelves/${fiction}/round`, { session, body: { goal: "top", compareTier: "A" } })).status).toBe(422);
    const before = (await call("GET", `/api/shelves/${fiction}`, { session })).body.round;
    expect(before.compareTier ?? null).toBeNull();

    const all = (await call("GET", `/api/shelves/${fiction}`, { session })).body.entities.map((e: { key: string }) => e.key) as string[];
    const inA = all.slice(0, 3);
    expect((await act(fiction, { t: "tier", keys: inA, tier: "A", before: null })).status).toBe(200);
    const started = await call("POST", `/api/shelves/${fiction}/round`, { session, body: { goal: "continue", compareTier: "A", fresh: true } });
    expect(started.status).toBe(200);
    expect(started.body.round.compareTier).toBe("A");
    let prompt = started.body.round.prompt;
    expect(inA).toContain(prompt.a);
    expect(inA).toContain(prompt.b);

    // A forged next pair from outside the tier is replaced.
    const outside = all.find((k) => !inA.includes(k))!;
    const s = await call("GET", `/api/shelves/${fiction}`, { session });
    const judged = await call("POST", `/api/shelves/${fiction}/actions`, {
      session,
      body: { actionId: randomUUID(), revision: s.body.shelf.revision, action: { t: "judge", a: prompt.a, b: prompt.b, r: "a" }, nextPrompt: { a: outside, b: inA[0] } },
    });
    expect(judged.status).toBe(200);
    prompt = judged.body.round.prompt;
    expect(prompt).not.toBeNull();
    expect(inA).toContain(prompt.a);
    expect(inA).toContain(prompt.b);

    // Moving one of the pair out of A retires the question without counting it.
    const count = judged.body.round.count;
    const moved = await act(fiction, { t: "tier", keys: [prompt.a], tier: "B", before: null });
    expect(moved.body.round.count).toBe(count);
    const after = moved.body.round.prompt;
    if (after) expect([after.a, after.b].every((k: string) => inA.includes(k) && k !== prompt.a)).toBe(true);

    const shelf = (await call("GET", `/api/shelves/${fiction}`, { session })).body;
    expect(shelf.events.filter((e: { action: { t: string } }) => e.action.t === "judge")).toHaveLength(1);
    expect(shelf.projection.order.length + shelf.projection.unplaced.length).toBe(all.length);

    // An ordinary Compare afterwards is unscoped.
    const plain = await call("POST", `/api/shelves/${fiction}/round`, { session, body: { goal: "continue" } });
    expect(plain.body.round.compareTier ?? null).toBeNull();
  });

  it("a session within a tier refuses answers from another one, undoes only its own, and keeps a hand-made order", async () => {
    const pile = await create("Scoped", fictionRule);
    const get = async () => (await call("GET", `/api/shelves/${pile}`, { session })).body;
    const post = async (body: Record<string, unknown>) => call("POST", `/api/shelves/${pile}/actions`, { session, body: { actionId: randomUUID(), revision: (await get()).shelf.revision, ...body } });
    const start = async (body: Record<string, unknown>) => (await call("POST", `/api/shelves/${pile}/round`, { session, body: { goal: "continue", fresh: true, ...body } })).body.round;
    const all = (await get()).entities.map((e: { key: string }) => e.key) as string[];
    const inA = all.slice(0, 2);
    await post({ action: { t: "tier", keys: inA, tier: "A", before: null } });
    await post({ action: { t: "place", keys: [all[4]], position: 1 } });
    await judgeCurrent(pile, 1);
    await post({ action: { t: "place", keys: [all[3]], position: 1 } });
    const manual = (await get()).projection;
    expect(manual.manualOrder).toBe(true);

    const { prompt } = await start({ compareTier: "A" });
    const undoBefore = await post({ action: { t: "undo" }, within: "A" });
    expect(undoBefore.status).toBe(422);
    const judge = { t: "judge", a: prompt.a, b: prompt.b, r: "a" };
    // A client can't claim the mark for itself, and gets it anyway inside the tier.
    const judged = await post({ action: judge, within: "A" });
    expect(judged.status).toBe(200);
    expect(judged.body.event.action).toEqual({ ...judge, scoped: true });
    // Two items: one pair, then nothing left to ask.
    expect(judged.body.round.prompt).toBeNull();
    expect((await get()).projection.manualOrder).toBe(true);
    const undone = await post({ action: { t: "undo" }, within: "A" });
    expect(undone.body.round.prompt).toEqual(prompt);
    expect((await post({ action: { t: "undo" }, within: "A" })).status).toBe(422);

    // Another device starts over: the late answer is refused, then saved on request as evidence.
    const plain = await start({});
    const late = await post({ action: judge, within: "A" });
    expect(late.status).toBe(409);
    expect(late.body.error).toBe("stale_scope");
    const kept = await post({ action: judge, within: "A", reviewed: true });
    expect(kept.status).toBe(200);
    expect(kept.body.event.action.scoped).toBe(true);
    expect(kept.body.round.prompt).toEqual(plain.prompt);
    expect(kept.body.round.count).toBe(0);
    await post({ action: { t: "tier", keys: [inA[0]], tier: "B", before: null } });
    expect((await post({ action: judge, within: "A", reviewed: true })).status).toBe(422);
    // Outside a tier a comparison still replaces the hand-made order, marked or not.
    const p = (await get()).round.prompt;
    const plainJudge = await post({ action: { t: "judge", a: p.a, b: p.b, r: "a", scoped: true } });
    expect(plainJudge.body.event.action.scoped).toBeUndefined();
    expect((await get()).projection.manualOrder).toBe(false);
  });

  it("creates All read once", async () => {
    const { db } = await import("@/server/db");
    await ensureAllRead(db(), owner);
    await ensureAllRead(db(), owner);
    const r = await call("GET", "/api/shelves", { session });
    expect(r.body.shelves.filter((s: { name: string }) => s.name === "All read")).toHaveLength(1);
    expect(r.body.shelves[0].size).toBe(9);
  });

  it("lists the other piles past one whose unit only a newer build knows, but not past a broken config", async () => {
    const known = await create("Known", fictionRule);
    const newer = await create("Newer", fictionRule);
    const { db } = await import("@/server/db");
    const patch = (config: object) => db().query("UPDATE shelves SET config = config || $2::jsonb WHERE id = $1", [newer, JSON.stringify(config)]);
    await patch({ unit: "hologram" });
    const r = await call("GET", "/api/shelves", { session });
    expect(r.status).toBe(200);
    expect(r.body.shelves.map((s: { id: string }) => s.id)).toEqual([known]);
    await patch({ unit: "book", topN: "ten" });
    expect((await call("GET", "/api/shelves", { session })).status).toBe(422);
  });

  it("CRITICAL: overlapping shelves stay independent through votes, tiers and exclusions", async () => {
    const fiction = await create("Fiction", fictionRule, { seed: { kind: "ratings" } });
    const seedSource = await create("Source", fictionRule);
    // Give the source some evidence, then copy weak priors from it into Novellas.
    await call("POST", `/api/shelves/${seedSource}/round`, { session, body: { goal: "focus", focus: keyOf(3), fresh: true } });
    for (let i = 0; i < 3; i++) await judgeCurrent(seedSource, 3);
    const novellas = await create("Novellas", novellaRule, { seed: { kind: "shelf", shelfId: seedSource, name: "Source" } });

    const before = await call("GET", `/api/shelves/${fiction}`, { session });
    expect(before.status).toBe(200);
    const novBefore = await call("GET", `/api/shelves/${novellas}`, { session });
    expect(Object.values(novBefore.body.seeds).some((v) => v != null)).toBe(true);

    // On Novellas: a focused comparison of All Systems Red vs Artificial Condition, reversed, tiered, excluded.
    await call("POST", `/api/shelves/${novellas}/round`, { session, body: { goal: "focus", focus: keyOf(4), fresh: true } });
    for (let i = 0; i < 2; i++) await judgeCurrent(novellas, 4);
    expect((await act(novellas, { t: "tier", keys: [keyOf(3)], tier: "F", before: null })).status).toBe(200);
    expect((await act(novellas, { t: "exclude", keys: [keyOf(5)] })).status).toBe(200);

    const after = await call("GET", `/api/shelves/${fiction}`, { session });
    expect(after.body.shelf.revision).toBe(before.body.shelf.revision);
    expect(after.body.events).toEqual(before.body.events);
    expect(after.body.entities.map((e: { key: string }) => e.key)).toEqual(before.body.entities.map((e: { key: string }) => e.key));
    expect(after.body.projection.order).toEqual(before.body.projection.order);
    for (const k of Object.keys(before.body.projection.estimates)) expect(after.body.projection.estimates[k].mean).toBeCloseTo(before.body.projection.estimates[k].mean, 10);

    const nov = await call("GET", `/api/shelves/${novellas}`, { session });
    expect(nov.body.events.filter((e: { action: { t: string } }) => e.action.t === "judge")).toHaveLength(2);
    expect(nov.body.projection.order.indexOf(keyOf(4))).toBeLessThan(nov.body.projection.order.indexOf(keyOf(3)));
    expect(nov.body.projection.unplaced).not.toContain(keyOf(5));
    expect(nov.body.projection.order).not.toContain(keyOf(5));
  });

  it("question changes require choosing to keep judgments", async () => {
    const id = await create("Fiction", fictionRule);
    await judgeCurrent(id, 1);
    const s = await call("GET", `/api/shelves/${id}`, { session });
    const r = await call("PATCH", `/api/shelves/${id}`, { session, body: { revision: s.body.shelf.revision, question: "Which would you reread?" } });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("question_change");
    const ok = await call("PATCH", `/api/shelves/${id}`, { session, body: { revision: s.body.shelf.revision, question: "Which would you reread?", questionChange: "keep" } });
    expect(ok.status).toBe(200);
  });

  it("deleting a seed source leaves the copied shelf intact", async () => {
    const src = await create("Source", fictionRule);
    await judgeCurrent(src, 1);
    const copy = await create("Copy", fictionRule, { seed: { kind: "shelf", shelfId: src, name: "Source" } });
    expect((await call("DELETE", `/api/shelves/${src}`, { session })).status).toBe(200);
    const r = await call("GET", `/api/shelves/${copy}`, { session });
    expect(r.status).toBe(200);
    expect(Object.values(r.body.seeds).some((v) => v != null)).toBe(true);
  });

  it("isolates tenants", async () => {
    const id = await create("Fiction", fictionRule);
    const { db } = await import("@/server/db");
    const other = await seedAccount(db());
    const otherSession = await sessionFor(db(), other);
    expect((await call("GET", `/api/shelves/${id}`, { session: otherSession })).status).toBe(404);
    expect((await call("DELETE", `/api/shelves/${id}`, { session: otherSession })).status).toBe(404);
    expect((await call("GET", `/api/shelves/${randomUUID()}`, { session })).status).toBe(404);
    expect((await call("GET", "/api/shelves")).status).toBe(401);
  });
});
