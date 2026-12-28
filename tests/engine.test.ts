import { describe, expect, it } from "vitest";
import { emptyState, replay, type ShelfState } from "@/domain/events";
import type { Action, StoredEvent } from "@/domain/types";
import { outcomeProbs, pairTerm, tierTerm, TIE_DELTA } from "@/engine/model";
import { project } from "@/engine/project";
import { next, informationGain, preferRetention, MIN_RETAINED_GAIN_RATIO } from "@/engine/schedule";
import type { Fit } from "@/engine/posterior";
import { pairId } from "@/domain/events";
import { afterAction, eligibleForRound, newRound, sessionUndoTarget, validScopedPair } from "@/domain/round";
import { findLoops, majorityEdges, directCounts } from "@/engine/insights";
import { place, placementTargets } from "@/engine/placement";

const ev = (actions: Action[]): StoredEvent[] => actions.map((action, i) => ({ seq: i + 1, actionId: `id-${i}`, action, at: "" }));
const keys = (n: number) => Array.from({ length: n }, (_, i) => `b:${i + 1}`);
const proj = (active: string[], state: ShelfState, seeds = new Map<string, number | null>(), topN = 3) =>
  project({ active, seeds, state, topN, revision: 1, draws: 128 });

describe("likelihood", () => {
  it("is symmetric at zero and sums to one", () => {
    const [a, t, b] = outcomeProbs(0);
    expect(a).toBeCloseTo(b, 12);
    expect(a + t + b).toBeCloseTo(1, 12);
    expect(t).toBeGreaterThan(0.1);
  });
  it("gradients match finite differences", () => {
    for (const d of [-3, -0.4, 0, 0.2, 2.5]) {
      for (const [wi, wj, ties] of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [2, 1, 3]]) {
        const h = 1e-5;
        const f = (x: number) => pairTerm(x, wi, wj, ties).f;
        const g = (f(d + h) - f(d - h)) / (2 * h);
        const second = (f(d + h) - 2 * f(d) + f(d - h)) / (h * h);
        const t = pairTerm(d, wi, wj, ties);
        expect(t.g).toBeCloseTo(g, 4);
        expect(t.h).toBeCloseTo(-second, 2);
        expect(t.h).toBeGreaterThanOrEqual(0);
      }
    }
    for (const theta of [-3, -1.2, 0, 0.5, 2.2]) for (let k = 0; k < 6; k++) {
      const h = 1e-5;
      const f = (x: number) => tierTerm(x, k).f;
      expect(tierTerm(theta, k).g).toBeCloseTo((f(theta + h) - f(theta - h)) / (2 * h), 4);
    }
  });
  it("tie probability peaks at zero difference", () => {
    expect(outcomeProbs(0)[1]).toBeGreaterThan(outcomeProbs(TIE_DELTA * 3)[1]);
  });
});

describe("fit", () => {
  it("starts symmetric with nothing placed", () => {
    const p = proj(keys(4), emptyState());
    expect(p.projection.order).toEqual([]);
    expect(p.projection.unplaced).toHaveLength(4);
    for (const k of keys(4)) expect(p.projection.estimates[k].mean).toBeCloseTo(0, 6);
  });

  it("orders a chain of wins and gives finite intervals", () => {
    const k = keys(5);
    const s = replay(ev(k.slice(0, -1).flatMap((a, i) => [{ t: "judge", a, b: k[i + 1], r: "a" } as Action, { t: "judge", a, b: k[i + 1], r: "a" } as Action])));
    const p = proj(k, s).projection;
    expect(p.order).toEqual(k);
    for (const key of k) {
      const e = p.estimates[key];
      expect(Number.isFinite(e.mean) && Number.isFinite(e.sd)).toBe(true);
      expect(e.lo).toBeLessThanOrEqual(e.rank);
      expect(e.hi).toBeGreaterThanOrEqual(e.rank);
    }
    expect(p.estimates[k[0]].pTop).toBeGreaterThan(p.estimates[k[4]].pTop);
  });

  it("ties pull competitors together", () => {
    const s1 = replay(ev([{ t: "judge", a: "b:1", b: "b:2", r: "a" }]));
    const s2 = replay(ev([{ t: "judge", a: "b:1", b: "b:2", r: "a" }, { t: "judge", a: "b:1", b: "b:2", r: "tie" }, { t: "judge", a: "b:1", b: "b:2", r: "tie" }]));
    const gap = (s: ShelfState) => {
      const e = proj(["b:1", "b:2"], s).projection.estimates;
      return e["b:1"].mean - e["b:2"].mean;
    };
    expect(gap(s2)).toBeLessThan(gap(s1));
  });

  it("weak priors are reversed by evidence", () => {
    const seeds = new Map([["b:1", 1], ["b:2", -1]]);
    const s = replay(ev(Array.from({ length: 4 }, () => ({ t: "judge", a: "b:2", b: "b:1", r: "a" }) as Action)));
    const p = proj(["b:1", "b:2"], s, seeds).projection;
    expect(p.order).toEqual(["b:2", "b:1"]);
  });

  it("latest tier replaces earlier tier evidence", () => {
    const s = replay(ev([{ t: "tier", keys: ["b:1"], tier: "F", before: null }, { t: "tier", keys: ["b:1"], tier: "S", before: null }, { t: "tier", keys: ["b:2"], tier: "C", before: null }]));
    const p = proj(["b:1", "b:2"], s).projection;
    expect(p.order).toEqual(["b:1", "b:2"]);
    expect(p.estimates["b:1"].suggested).toBe("S");
  });

  it("undo cancels the latest effective event", () => {
    const s = replay(ev([{ t: "judge", a: "b:1", b: "b:2", r: "a" }, { t: "judge", a: "b:2", b: "b:3", r: "a" }, { t: "undo" }]));
    expect(s.judgments).toHaveLength(1);
    const s2 = replay(ev([{ t: "judge", a: "b:1", b: "b:2", r: "a" }, { t: "undo" }, { t: "undo" }]));
    expect(s2.judgments).toHaveLength(0);
  });
});

describe("placement", () => {
  it("stable block move clamps and keeps relative order", () => {
    const order = ["a", "b", "c", "d", "e"];
    expect(place(order, ["d", "b"], 1)).toEqual(["b", "d", "a", "c", "e"]);
    expect(place(order, ["a"], 99)).toEqual(["b", "c", "d", "e", "a"]);
    expect(place(order, ["c"], 3)).toEqual(order);
    expect(place(order, ["x"], 1, new Set(order))).toEqual(order);
    expect(place(order, ["new"], 2)).toEqual(["a", "new", "b", "c", "d", "e"]);
  });

  it("move to #3 fabricates no wins and later evidence can move it again", () => {
    const k = keys(6);
    const chain: Action[] = k.slice(0, -1).map((a, i) => ({ t: "judge", a, b: k[i + 1], r: "a" }));
    const s = replay(ev(chain));
    const before = proj(k, s);
    const means = new Map(k.map((x) => [x, before.projection.estimates[x].mean]));
    const order = place(before.projection.order, ["b:6"], 3);
    const targets = placementTargets(order, ["b:6"], means);
    expect(targets["b:6"]).toBeLessThan(means.get("b:2")!);
    expect(targets["b:6"]).toBeGreaterThan(means.get("b:3")!);
    const moved = replay(ev([...chain, { t: "place", keys: ["b:6"], position: 3, targets, order }]));
    expect(moved.judgments).toHaveLength(chain.length);
    const after = proj(k, moved).projection;
    expect(after.order.indexOf("b:6")).toBe(2);
    expect(after.manualOrder).toBe(true);
    const counts = directCounts(moved.judgments, new Set(k));
    expect(counts.get("b:6")).toEqual({ wins: 0, losses: 1, ties: 0, opponents: 1 });
    const refined = replay(ev([...chain, { t: "place", keys: ["b:6"], position: 3, targets, order }, ...Array.from({ length: 6 }, () => ({ t: "judge", a: "b:4", b: "b:6", r: "a" }) as Action)]));
    const p2 = proj(k, refined).projection;
    expect(p2.manualOrder).toBe(false);
    expect(p2.order.indexOf("b:6")).toBeGreaterThan(p2.order.indexOf("b:4"));
  });

  it("flat start uses normal quantiles", () => {
    const t = placementTargets(["a", "b", "c"], ["a"], new Map([["a", 0], ["b", 0], ["c", 0]]));
    expect(t.a).toBeGreaterThan(0.5);
  });
});

describe("scheduler", () => {
  const k = keys(12);
  const s = replay(ev(k.slice(0, -1).map((a, i) => ({ t: "judge", a, b: k[i + 1], r: "a" }) as Action)));
  const p = proj(k, s, new Map(), 5);
  const base = { keys: p.built.keys, fit: p.fit, counts: p.built.counts, focus: null, topN: 5, seed: 7 };
  const round = { count: 0, seen: [] as string[], skippedSides: [] as string[], recent: [] as string[] };

  it("never repeats a pair within a round and exhausts", () => {
    const small = keys(4);
    const ps = proj(small, emptyState());
    const r = { ...round };
    const asked = new Set<string>();
    for (let i = 0; i < 10; i++) {
      const q = next({ keys: ps.built.keys, fit: ps.fit, counts: ps.built.counts, goal: "continue", focus: null, topN: 2, seed: i, round: { ...r, count: i } });
      if (!q) break;
      const id = [q.a, q.b].sort().join("|");
      expect(asked.has(id)).toBe(false);
      asked.add(id);
      r.seen = [...r.seen, id];
    }
    expect(asked.size).toBe(6);
  });

  it("top N focuses on the cutoff", () => {
    const q = next({ ...base, goal: "top", round })!;
    const ranks = [q.a, q.b].map((x) => p.projection.order.indexOf(x) + 1);
    expect(Math.min(...ranks)).toBeLessThanOrEqual(9);
    expect(Math.max(...ranks)).toBeGreaterThanOrEqual(3);
  });

  it("focus always includes the target and respects skipped sides", () => {
    const q = next({ ...base, goal: "focus", focus: "b:7", round })!;
    expect([q.a, q.b]).toContain("b:7");
    expect(next({ ...base, goal: "focus", focus: "b:7", round: { ...round, skippedSides: ["b:7"] } })).toBeNull();
  });

  it("prefers informative pairs over settled ones", () => {
    const settled = replay(ev([...Array.from({ length: 8 }, () => ({ t: "judge", a: "b:1", b: "b:2", r: "a" }) as Action)]));
    const q = proj(keys(4), settled);
    const ix = (k: string) => q.built.index.get(k)!;
    expect(informationGain(q.fit, ix("b:3"), ix("b:4"))).toBeGreaterThan(informationGain(q.fit, ix("b:1"), ix("b:2")));
  });
});

describe("winner continuity", () => {
  const K = keys(8);
  /** A deterministic fit without draws: the gain of a pair is the entropy of its outcome at the mean difference. */
  const fitOf = (means: number[]): Fit => ({ n: means.length, mean: Float64Array.from(means), sd: new Float64Array(means.length), draws: new Float64Array(0), nDraws: 0, iterations: 0, converged: true });
  const flat = fitOf(K.map(() => 0));
  const args = (over: Record<string, unknown> = {}) => ({
    keys: K,
    fit: flat,
    counts: K.map(() => 0),
    goal: "continue" as const,
    focus: null,
    topN: 3,
    seed: 11,
    ...over,
    round: { count: 1, seen: [pairId("b:1", "b:2")], skippedSides: [] as string[], recent: ["b:1", "b:2"], winnerSide: "a" as "a" | "b" | null | undefined, ...((over.round as object) ?? {}) },
  });

  it("keeps the 90% threshold inclusive and based on raw gain", () => {
    expect(MIN_RETAINED_GAIN_RATIO).toBe(0.9);
    expect(preferRetention(0.8999, 1)).toBe(false);
    expect(preferRetention(0.9, 1)).toBe(true);
    expect(preferRetention(0.18, 0.2)).toBe(true);
    expect(preferRetention(0.9001, 1)).toBe(true);
    expect(preferRetention(1.5, 1)).toBe(true);
    expect(preferRetention(0, 0)).toBe(false);
    expect(preferRetention(0.01, 0)).toBe(true);
  });

  it("keeps the winner in its original slot, left or right", () => {
    for (let seed = 1; seed <= 6; seed++) {
      expect(next(args({ seed }))!.a).toBe("b:1");
      const right = next(args({ seed, round: { winnerSide: "b" } }))!;
      expect(right.b).toBe("b:2");
      expect(right.a).not.toBe("b:1");
    }
  });

  it("a victorious challenger becomes the next incumbent", () => {
    const first = next(args())!;
    expect(first.a).toBe("b:1");
    // The challenger on the right won: the next prompt keeps it on the right.
    const second = next(args({ round: { count: 2, seen: [pairId("b:1", "b:2"), pairId(first.a, first.b)], recent: [first.a, first.b], winnerSide: "b" } }))!;
    expect(second.b).toBe(first.b);
    expect(second.a).not.toBe(first.a);
  });

  it("retains the same winner across three successive comparisons without repeating a pair", () => {
    let round = { count: 1, seen: [pairId("b:1", "b:2")], skippedSides: [] as string[], recent: ["b:1", "b:2"], winnerSide: "a" as "a" | "b" | null };
    const faced = new Set(["b:2"]);
    for (let i = 0; i < 3; i++) {
      const q = next({ ...args(), seed: 20 + i, round })!;
      expect(q.a).toBe("b:1");
      expect(faced.has(q.b)).toBe(false);
      faced.add(q.b);
      round = { count: round.count + 1, seen: [...round.seen, pairId(q.a, q.b)], skippedSides: [], recent: [q.a, q.b], winnerSide: "a" };
    }
    expect(faced.size).toBe(4);
  });

  it("without a winner the previous pair is avoided, as before", () => {
    for (const winnerSide of [undefined, null]) {
      const q = next(args({ round: { winnerSide } }))!;
      expect([q.a, q.b]).not.toContain("b:1");
      expect([q.a, q.b]).not.toContain("b:2");
    }
    const noRecent = next(args({ round: { recent: [], winnerSide: "a" } }))!;
    expect(noRecent).not.toBeNull();
  });

  it("within a tier: asks only eligible pairs, and drops a winner outside it", () => {
    const eligibleKeys = new Set(["b:3", "b:4", "b:5"]);
    for (let i = 0; i < 12; i++) {
      const q = next(args({ seed: i, eligibleKeys }))!;
      expect(eligibleKeys.has(q.a) && eligibleKeys.has(q.b)).toBe(true);
    }
    expect(next(args({ eligibleKeys: new Set(["b:3"]) }))).toBeNull();
    const two = next(args({ eligibleKeys: new Set(["b:3", "b:4"]) }))!;
    expect([two.a, two.b].sort()).toEqual(["b:3", "b:4"]);
    expect(next(args({ eligibleKeys: new Set(["b:3", "b:4"]), round: { seen: [pairId("b:1", "b:2"), pairId("b:3", "b:4")] } }))).toBeNull();
    expect(next(args({ eligibleKeys: new Set(["b:3", "b:4", "b:5"]), round: { skippedSides: ["b:3", "b:4"] } }))).toBeNull();
  });

  it("only Continue retains a winner", () => {
    const top = next(args({ goal: "top" }))!;
    expect([top.a, top.b]).not.toContain("b:1");
    const big = keys(14);
    const focus = next({ keys: big, fit: fitOf(big.map(() => 0)), counts: big.map(() => 0), goal: "focus", focus: "b:9", topN: 3, seed: 5, round: { count: 1, seen: [pairId("b:1", "b:2")], skippedSides: [], recent: ["b:1", "b:2"], winnerSide: "a" } })!;
    expect([focus.a, focus.b]).toContain("b:9");
  });

  it("falls back to a stronger fresh pair when the winner's best matchup is below 90%", () => {
    // Winner and loser sit at 0, everyone else at 3: the winner has no close challenger, fresh pairs are even.
    const lopsided = fitOf([0, 0, 3, 3, 3, 3, 3, 3]);
    for (let seed = 1; seed <= 5; seed++) {
      const q = next(args({ fit: lopsided, seed }))!;
      expect([q.a, q.b]).not.toContain("b:1");
      expect([q.a, q.b]).not.toContain("b:2");
    }
  });

  it("retains when the winner has an equally informative challenger even though fresh pairs exist", () => {
    const close = fitOf([0, 0, 0, 3, 3, 3, 3, 3]);
    for (let seed = 1; seed <= 5; seed++) expect(next(args({ fit: close, seed }))!.a).toBe("b:1");
  });

  it("applies the fifth-question coverage rule to retained pairs too", () => {
    const counts = K.map(() => 3);
    counts[6] = 0;
    for (let seed = 1; seed <= 4; seed++) {
      const q = next(args({ counts, seed, round: { count: 4, seen: [pairId("b:1", "b:2")] } }))!;
      expect(q).toEqual({ a: "b:1", b: "b:7" });
    }
  });

  it("ignores a skipped winner and an excluded (absent) winner", () => {
    const skipped = next(args({ round: { skippedSides: ["b:1"] } }))!;
    expect([skipped.a, skipped.b]).not.toContain("b:1");
    const without = K.filter((x) => x !== "b:1");
    const excluded = next(args({ keys: without, fit: fitOf(without.map(() => 0)), counts: without.map(() => 0) }))!;
    expect(excluded).not.toBeNull();
    expect([excluded.a, excluded.b]).not.toContain("b:1");
  });

  it("uses the winner when it is the only option and exhausts to null", () => {
    const three = keys(3);
    const f3 = fitOf([0, 0, 0]);
    const only = next({ keys: three, fit: f3, counts: [0, 0, 0], goal: "continue", focus: null, topN: 2, seed: 1, round: { count: 1, seen: [pairId("b:1", "b:2")], skippedSides: [], recent: ["b:1", "b:2"], winnerSide: "a" } });
    expect(only).toEqual({ a: "b:1", b: "b:3" });
    const all = three.flatMap((x, i) => three.slice(i + 1).map((y) => pairId(x, y)));
    expect(next({ keys: three, fit: f3, counts: [0, 0, 0], goal: "continue", focus: null, topN: 2, seed: 1, round: { count: 3, seen: all, skippedSides: [], recent: ["b:1", "b:3"], winnerSide: "a" } })).toBeNull();
  });

  it("falls back to any valid pair when neither a retained nor a fresh pair exists", () => {
    // Only b:1, b:2, b:3: the winner b:1 already faced b:3 too, so every remaining pair touches a recent book.
    const three = keys(3);
    const q = next({ keys: three, fit: fitOf([0, 0, 0]), counts: [0, 0, 0], goal: "continue", focus: null, topN: 2, seed: 1, round: { count: 2, seen: [pairId("b:1", "b:2"), pairId("b:1", "b:3")], skippedSides: [], recent: ["b:1", "b:3"], winnerSide: "a" } });
    expect(q).not.toBeNull();
    expect([q!.a, q!.b].sort()).toEqual(["b:2", "b:3"]);
  });

  it("ignores a winnerSide that does not resolve to a recent book", () => {
    expect(next(args({ round: { recent: ["b:1"], winnerSide: "b" } }))).not.toBeNull();
    expect(next(args({ round: { recent: ["zz", "yy"], winnerSide: "a" } }))).not.toBeNull();
  });

  it("stays within the candidate pool at 1,000 books", () => {
    const big = keys(1000);
    const fit = fitOf(big.map((_, i) => (i % 97) / 40));
    const q = next({ keys: big, fit, counts: big.map(() => 1), goal: "continue", focus: null, topN: 10, seed: 3, round: { count: 1, seen: [pairId("b:1", "b:2")], skippedSides: [], recent: ["b:1", "b:2"], winnerSide: "b" } })!;
    expect(q).not.toBeNull();
    expect(q.a).not.toBe(q.b);
  });
});

describe("loops", () => {
  const judge = (a: string, b: string): Action => ({ t: "judge", a, b, r: "a" });
  it("finds a triangle once, ignoring ties and cancelled votes", () => {
    const s = replay(ev([judge("x", "y"), judge("y", "z"), judge("z", "x"), judge("p", "q"), judge("q", "p"), { t: "judge", a: "q", b: "r", r: "tie" }]));
    const loops = findLoops(majorityEdges(s.judgments, new Set(["x", "y", "z", "p", "q", "r"])));
    expect(loops).toHaveLength(1);
    expect(loops[0].keys).toEqual(["x", "y", "z"]);
  });
  it("finds a four-cycle with no triangle and drops excluded members", () => {
    const s = replay(ev([judge("a", "b"), judge("b", "c"), judge("c", "d"), judge("d", "a")]));
    const all = findLoops(majorityEdges(s.judgments, new Set(["a", "b", "c", "d"])));
    expect(all).toHaveLength(1);
    expect(all[0].keys).toEqual(["a", "b", "c", "d"]);
    expect(findLoops(majorityEdges(s.judgments, new Set(["a", "b", "c"])))).toHaveLength(0);
  });
});

describe("a large tier", () => {
  it("only ever asks about its own items over a long session", () => {
    const all = Array.from({ length: 400 }, (_, i) => `m:${i + 1}`);
    const inA = new Set(all.filter((_, i) => i % 2 === 0));
    const events: StoredEvent[] = [{ seq: 1, actionId: "t", at: "", action: { t: "tier", keys: [...inA], tier: "A", before: null } }];
    let round = newRound({ goal: "continue", focus: null, topN: 10, startOrder: [], compareTier: "A", startSeq: 2 });
    for (let i = 0; i < 25; i++) {
      const state = replay(events);
      const p = project({ active: all, seeds: new Map(), state, topN: 10, revision: i, draws: 16 });
      const eligible = eligibleForRound(round, all, state.tiers);
      const prompt = next({ keys: p.built.keys, fit: p.fit, counts: p.built.counts, goal: "continue", focus: null, topN: 10, round, seed: i, eligibleKeys: eligible });
      expect(prompt).not.toBeNull();
      round = { ...round, prompt };
      expect(validScopedPair(round, all, state.tiers)).toBe(true);
      expect(inA.has(prompt!.a) && inA.has(prompt!.b)).toBe(true);
      const action = { t: "judge", a: prompt!.a, b: prompt!.b, r: "a", scoped: true } as const;
      events.push({ seq: i + 2, actionId: String(i), at: "", action });
      round = afterAction(round, i + 2, action, null);
    }
    expect(sessionUndoTarget(events, round)).toBe(26);
    expect(sessionUndoTarget(events.slice(0, 1), round)).toBeNull();
  });
});
