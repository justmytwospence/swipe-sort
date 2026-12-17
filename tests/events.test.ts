import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { call, freshDb, keyOf, seedAccount, sessionFor, testEnv } from "./support";
import { afterAction, newRound, undoRound } from "@/domain/round";
import { defaultConfig, type Action, type Round, type ShelfConfig } from "@/domain/types";

type Prompt = { a: string; b: string };

let session: string;
beforeEach(async () => {
  testEnv();
  const database = await freshDb();
  const owner = await seedAccount(database);
  session = await sessionFor(database, owner);
});

const create = async (extra: Partial<ShelfConfig> = {}) => {
  const r = await call("POST", "/api/shelves", { session, body: { name: "Everything", question: "Which book did you like more?", config: defaultConfig(extra) } });
  expect(r.status).toBe(201);
  return r.body.id as string;
};
const load = async (shelf: string) => {
  const r = await call("GET", `/api/shelves/${shelf}`, { session });
  expect(r.status).toBe(200);
  return r.body;
};
const post = (shelf: string, body: Record<string, unknown>) => call("POST", `/api/shelves/${shelf}/actions`, { session, body });
const act = async (shelf: string, action: unknown) => post(shelf, { actionId: randomUUID(), revision: (await load(shelf)).shelf.revision, action });
const judgeCurrent = async (shelf: string, r: "a" | "b" = "a") => {
  const s = await load(shelf);
  const p = s.round.prompt as Prompt;
  const res = await post(shelf, { actionId: randomUUID(), revision: s.shelf.revision, action: { t: "judge", a: p.a, b: p.b, r } });
  expect(res.status).toBe(200);
  return { prompt: p, res };
};
const judgments = (s: { events: { action: { t: string } }[] }) => s.events.filter((e) => e.action.t === "judge").length;

describe("evidence events", () => {
  it("is idempotent per actionId", async () => {
    const shelf = await create();
    const s = await load(shelf);
    const p = s.round.prompt as Prompt;
    const body = { actionId: randomUUID(), revision: s.shelf.revision, action: { t: "judge", a: p.a, b: p.b, r: "a" } };
    const first = await post(shelf, body);
    expect(first.status).toBe(200);
    expect(first.body.duplicate).toBeUndefined();
    const again = await post(shelf, body);
    expect(again.status).toBe(200);
    expect(again.body.duplicate).toBe(true);
    expect(again.body.event.seq).toBe(first.body.event.seq);
    expect(again.body.revision).toBe(first.body.revision);
    const after = await load(shelf);
    expect(after.events).toHaveLength(1);
    expect(after.round.count).toBe(1);
  });

  it("rejects a stale revision with the current one", async () => {
    const shelf = await create();
    const s = await load(shelf);
    await judgeCurrent(shelf);
    const p = (await load(shelf)).round.prompt as Prompt;
    const r = await post(shelf, { actionId: randomUUID(), revision: s.shelf.revision, action: { t: "judge", a: p.a, b: p.b, r: "a" } });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("conflict");
    expect(r.body.revision).toBe(s.shelf.revision + 1);
    expect(judgments(await load(shelf))).toBe(1);
  });

  it("only accepts answers to the current prompt", async () => {
    const shelf = await create();
    const s = await load(shelf);
    const p = s.round.prompt as Prompt;
    const swapped = await post(shelf, { actionId: randomUUID(), revision: s.shelf.revision, action: { t: "judge", a: p.b, b: p.a, r: "a" } });
    expect(swapped.status).toBe(409);
    expect(swapped.body.error).toBe("stale_prompt");
    expect(swapped.body.round.prompt).toEqual(p);
    const other = [keyOf(1), keyOf(2), keyOf(3), keyOf(4)].filter((k) => k !== p.a && k !== p.b).slice(0, 2);
    const wrong = await post(shelf, { actionId: randomUUID(), revision: s.shelf.revision, action: { t: "skip", a: other[0], b: other[1] } });
    expect(wrong.status).toBe(409);
    expect(wrong.body.error).toBe("stale_prompt");
    expect((await load(shelf)).events).toHaveLength(0);
  });

  it("undo after reload restores the previous prompt and removes the judgment", async () => {
    const shelf = await create();
    expect((await act(shelf, { t: "undo" })).status).toBe(422);
    const { prompt } = await judgeCurrent(shelf);
    const reloaded = await load(shelf);
    expect(reloaded.projection.order).toHaveLength(2);
    expect(reloaded.round.prompt).not.toEqual(prompt);
    const undo = await act(shelf, { t: "undo" });
    expect(undo.status).toBe(200);
    expect(undo.body.event.action.ref).toBe(1);
    expect(undo.body.round.prompt).toEqual(prompt);
    expect(undo.body.round.count).toBe(0);
    const after = await load(shelf);
    expect(after.round.prompt).toEqual(prompt);
    expect(after.projection.order).toEqual([]);
    expect(after.projection.unplaced).toContain(prompt.a);
    const none = await act(shelf, { t: "undo" });
    expect(none.status).toBe(422);
    expect(none.body.error).toBe("nothing_to_undo");
  });

  it("exclude replaces the prompt without counting; restore brings evidence back", async () => {
    const shelf = await create();
    const { prompt: p1 } = await judgeCurrent(shelf, "a");
    const s = await load(shelf);
    expect(s.round.count).toBe(1);
    const p2 = s.round.prompt as Prompt;
    const ex = await act(shelf, { t: "exclude", keys: [p2.a] });
    expect(ex.status).toBe(200);
    expect(ex.body.round.count).toBe(1);
    expect(ex.body.round.prompt).not.toBeNull();
    expect([ex.body.round.prompt.a, ex.body.round.prompt.b]).not.toContain(p2.a);

    // Exclude one side of the judged pair (if the prompt exclusion did not already).
    const x = p2.a === p1.a || p2.a === p1.b ? p2.a : p1.a;
    const y = x === p1.a ? p1.b : p1.a;
    if (x !== p2.a) expect((await act(shelf, { t: "exclude", keys: [x] })).status).toBe(200);
    const excluded = await load(shelf);
    expect(excluded.projection.order).not.toContain(x);
    expect(excluded.projection.unplaced).not.toContain(x);
    expect(excluded.projection.order).not.toContain(y);
    expect(excluded.projection.unplaced).toContain(y);
    expect(judgments(excluded)).toBe(1);

    const restored = await act(shelf, { t: "restore", keys: [x] });
    expect(restored.status).toBe(200);
    const back = await load(shelf);
    expect(back.projection.order).toEqual([p1.a, p1.b]);
    expect((await act(shelf, { t: "restore", keys: [x] })).status).toBe(422);
  });

  it("excludes a grouped series competitor", async () => {
    const shelf = await create({ grouping: { series: "group", seriesOverrides: {}, seriesChoice: {}, custom: [] } });
    const s = await load(shelf);
    const keys = s.entities.map((e: { key: string }) => e.key);
    expect(keys).toContain("s:900");
    expect(keys).not.toContain(keyOf(3));
    const r = await act(shelf, { t: "exclude", keys: ["s:900"] });
    expect(r.status).toBe(200);
    const after = await load(shelf);
    expect(after.projection.unplaced).not.toContain("s:900");
    expect(after.projection.order).not.toContain("s:900");
    if (after.round.prompt) expect([after.round.prompt.a, after.round.prompt.b]).not.toContain("s:900");
  });

  it("place moves a competitor without recording judgments until new evidence arrives", async () => {
    const shelf = await create();
    const { prompt: p1 } = await judgeCurrent(shelf, "a");
    expect((await load(shelf)).projection.order).toEqual([p1.a, p1.b]);
    const k = p1.b;
    const r = await act(shelf, { t: "place", keys: [k], position: 1 });
    expect(r.status).toBe(200);
    expect(r.body.event.action.order[0]).toBe(k);
    const placed = await load(shelf);
    expect(placed.projection.order[0]).toBe(k);
    expect(placed.projection.manualOrder).toBe(true);
    expect(judgments(placed)).toBe(1);
    expect(placed.round.count).toBe(1);
    await judgeCurrent(shelf, "a");
    const after = await load(shelf);
    expect(after.projection.manualOrder).toBe(false);
    expect(judgments(after)).toBe(2);
  });

  it("ends a round after ten prompts with a recap and starts a fresh one", async () => {
    const shelf = await create();
    for (let i = 0; i < 9; i++) await judgeCurrent(shelf, i % 2 ? "a" : "b");
    const s = await load(shelf);
    const p = s.round.prompt as Prompt;
    const skip = await post(shelf, { actionId: randomUUID(), revision: s.shelf.revision, action: { t: "skip", a: p.a, b: p.b } });
    expect(skip.status).toBe(200);
    const done = await load(shelf);
    expect(done.round.count).toBe(10);
    expect(done.round.prompt).toBeNull();
    expect(done.round.recap).toMatchObject({ choices: 9, skips: 1 });
    expect(typeof done.round.recap.moved).toBe("number");
    const fresh = await call("POST", `/api/shelves/${shelf}/round`, { session, body: { goal: "continue", fresh: true } });
    expect(fresh.status).toBe(200);
    expect(fresh.body.round).toMatchObject({ goal: "continue", count: 0, recap: null });
    expect(fresh.body.round.prompt).not.toBeNull();
    expect(fresh.body.round.startOrder).toEqual(done.projection.order);
  });

  it("quick tier walks untiered competitors first, and undo rewinds the cursor", async () => {
    const shelf = await create();
    expect((await act(shelf, { t: "tier", keys: [keyOf(1)], tier: "S", before: null })).status).toBe(200);
    const start = await call("POST", `/api/shelves/${shelf}/round`, { session, body: { goal: "quick", fresh: true } });
    expect(start.status).toBe(200);
    const round = start.body.round;
    expect(round.prompt).toBeNull();
    expect(round.quickIndex).toBe(0);
    expect(round.quick).toHaveLength(10);
    expect(round.quick[round.quick.length - 1]).toBe(keyOf(1));
    expect(round.quick.slice(0, -1)).not.toContain(keyOf(1));

    const first = round.quick[0];
    const t = await act(shelf, { t: "tier", keys: [first], tier: "A", before: null });
    expect(t.status).toBe(200);
    expect(t.body.round.quickIndex).toBe(1);
    expect((await load(shelf)).round.quickIndex).toBe(1);
    const u = await act(shelf, { t: "undo" });
    expect(u.status).toBe(200);
    expect(u.body.round.quickIndex).toBe(0);
    const after = await load(shelf);
    expect(after.round.quickIndex).toBe(0);
    expect(after.projection.estimates[first].placed).toBe(false);
  });
});

describe("winner continuity metadata", () => {
  const post1 = async (shelf: string, action: Record<string, unknown>) => {
    const s = await load(shelf);
    const res = await post(shelf, { actionId: randomUUID(), revision: s.shelf.revision, action });
    expect(res.status).toBe(200);
    return res;
  };
  const current = async (shelf: string) => ((await load(shelf)).round as Round);

  it("records the decisive side, survives reload and clears on ties and both kinds of skip", async () => {
    const shelf = await create();
    expect((await current(shelf)).winnerSide ?? null).toBeNull();
    let p = (await current(shelf)).prompt as Prompt;
    const a = await post1(shelf, { t: "judge", a: p.a, b: p.b, r: "a" });
    expect(a.body.round.winnerSide).toBe("a");
    expect(a.body.round.recent).toEqual([p.a, p.b]);
    expect((await current(shelf)).winnerSide).toBe("a");

    p = (await current(shelf)).prompt as Prompt;
    const b = await post1(shelf, { t: "judge", a: p.a, b: p.b, r: "b" });
    expect(b.body.round.winnerSide).toBe("b");
    expect((await current(shelf)).winnerSide).toBe("b");

    p = (await current(shelf)).prompt as Prompt;
    expect((await post1(shelf, { t: "judge", a: p.a, b: p.b, r: "tie" })).body.round.winnerSide).toBeNull();
    p = (await current(shelf)).prompt as Prompt;
    await post1(shelf, { t: "judge", a: p.a, b: p.b, r: "a" });
    p = (await current(shelf)).prompt as Prompt;
    expect((await post1(shelf, { t: "skip", a: p.a, b: p.b })).body.round.winnerSide).toBeNull();
    p = (await current(shelf)).prompt as Prompt;
    await post1(shelf, { t: "judge", a: p.a, b: p.b, r: "b" });
    p = (await current(shelf)).prompt as Prompt;
    expect((await post1(shelf, { t: "skipSide", key: p.a, other: p.b })).body.round.winnerSide).toBeNull();
    expect((await current(shelf)).winnerSide ?? null).toBeNull();
  });

  it("clears on exclusion, and undo restores the earlier winner (or null)", async () => {
    const shelf = await create();
    let p = (await current(shelf)).prompt as Prompt;
    await post1(shelf, { t: "judge", a: p.a, b: p.b, r: "b" });
    p = (await current(shelf)).prompt as Prompt;
    await post1(shelf, { t: "judge", a: p.a, b: p.b, r: "a" });
    expect((await current(shelf)).winnerSide).toBe("a");
    const undone = await post1(shelf, { t: "undo" });
    expect(undone.body.round.winnerSide).toBe("b");
    expect((await current(shelf)).winnerSide).toBe("b");
    const again = await post1(shelf, { t: "undo" });
    expect(again.body.round.winnerSide).toBeNull();
    expect((await current(shelf)).winnerSide ?? null).toBeNull();

    p = (await current(shelf)).prompt as Prompt;
    await post1(shelf, { t: "judge", a: p.a, b: p.b, r: "a" });
    p = (await current(shelf)).prompt as Prompt;
    const ex = await post1(shelf, { t: "exclude", keys: [p.a] });
    expect(ex.body.round.winnerSide).toBeNull();
  });

  it("clears on placement and tier edits, and a new round starts with no winner", async () => {
    const shelf = await create();
    let p = (await current(shelf)).prompt as Prompt;
    await post1(shelf, { t: "judge", a: p.a, b: p.b, r: "a" });
    expect((await post1(shelf, { t: "tier", keys: [keyOf(1)], tier: "S", before: null })).body.round.winnerSide).toBeNull();
    p = (await current(shelf)).prompt as Prompt;
    await post1(shelf, { t: "judge", a: p.a, b: p.b, r: "b" });
    expect((await post1(shelf, { t: "place", keys: [p.a], position: 1 })).body.round.winnerSide).toBeNull();
    p = (await current(shelf)).prompt as Prompt;
    await post1(shelf, { t: "judge", a: p.a, b: p.b, r: "a" });
    const fresh = await call("POST", `/api/shelves/${shelf}/round`, { session, body: { goal: "continue", fresh: true } });
    expect(fresh.status).toBe(200);
    expect(fresh.body.round.winnerSide ?? null).toBeNull();
  });

  it("keeps the winner through a ten-prompt round only for decisive answers and clears it at the recap", async () => {
    const shelf = await create();
    for (let i = 0; i < 9; i++) await judgeCurrent(shelf, "a");
    expect((await current(shelf)).winnerSide).toBe("a");
    const last = await judgeCurrent(shelf, "b");
    expect(last.res.body.round.recap).not.toBeNull();
    expect((await current(shelf)).winnerSide).toBe("b");
    const next = await call("POST", `/api/shelves/${shelf}/round`, { session, body: { goal: "continue", fresh: true } });
    expect(next.body.round.winnerSide ?? null).toBeNull();
  });
});

describe("round transitions (pure)", () => {
  const base = () => ({ ...newRound({ goal: "continue", focus: null, topN: 3, startOrder: [] }), prompt: { a: "x", b: "y" } });
  const step = (r: Round, action: Action, seq = r.stack.length + 1) => afterAction(r, seq, action, { a: "p", b: "q" }, () => 0);

  it("initialises winnerSide as null and snapshots it explicitly", () => {
    const r = base();
    expect(r.winnerSide).toBeNull();
    const after = step(r, { t: "judge", a: "x", b: "y", r: "b" });
    expect(after.winnerSide).toBe("b");
    expect(after.stack[0].snap.winnerSide).toBeNull();
    expect(step(after, { t: "judge", a: "p", b: "q", r: "a" }).stack[1].snap.winnerSide).toBe("b");
  });

  it("only Continue sets it; ties, skips and non-answers clear it", () => {
    for (const goal of ["top", "focus"] as const) expect(step({ ...base(), goal, focus: goal === "focus" ? "x" : null }, { t: "judge", a: "x", b: "y", r: "a" }).winnerSide).toBeNull();
    const won = { ...base(), winnerSide: "a" as const };
    for (const action of [
      { t: "judge", a: "x", b: "y", r: "tie" },
      { t: "skip", a: "x", b: "y" },
      { t: "skipSide", key: "x", other: "y" },
      { t: "exclude", keys: ["zz"] },
      { t: "restore", keys: ["zz"] },
      { t: "tier", keys: ["x"], tier: "A", before: null },
      { t: "place", keys: ["x"], position: 1 },
    ] as Action[]) expect(step(won, action).winnerSide).toBeNull();
  });

  it("undo restores the snapshot, treating a legacy snapshot as no winner", () => {
    const r = step(base(), { t: "judge", a: "x", b: "y", r: "a" }, 1);
    expect(undoRound(r, 1).winnerSide).toBeNull();
    const legacy: Round = { ...r, stack: [{ seq: 1, snap: (({ winnerSide: _w, ...rest }) => rest)(r.stack[0].snap) }] };
    expect(undoRound(legacy, 1).winnerSide).toBeNull();
    const two = step(step(base(), { t: "judge", a: "x", b: "y", r: "a" }, 1), { t: "judge", a: "p", b: "q", r: "b" }, 2);
    expect(two.winnerSide).toBe("b");
    expect(undoRound(two, 2).winnerSide).toBe("a");
  });

  it("round JSON without the field still works", () => {
    const stored = JSON.parse(JSON.stringify(base())) as Round;
    delete stored.winnerSide;
    expect(step(stored, { t: "judge", a: "x", b: "y", r: "a" }).winnerSide).toBe("a");
  });
});
