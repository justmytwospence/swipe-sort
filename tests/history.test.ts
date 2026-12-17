import { describe, expect, it } from "vitest";
import { replay } from "@/domain/events";
import type { Action, StoredEvent } from "@/domain/types";
import { rankHistory, sampleIndices, type HistoryInput } from "@/engine/history";
import { project } from "@/engine/project";

const ev = (actions: Action[]): StoredEvent[] => actions.map((action, i) => ({ seq: i + 1, actionId: `id-${i}`, action, at: `2025-01-${String((i % 28) + 1).padStart(2, "0")}T00:00:00.000Z` }));
const keys = (n: number) => Array.from({ length: n }, (_, i) => `b:${i + 1}`);
const win = (a: string, b: string): Action => ({ t: "judge", a, b, r: "a" });
const input = (events: StoredEvent[], members = keys(5), topN = 3): HistoryInput => ({ members, seeds: [], events, topN });

describe("rankHistory", () => {
  it("has no points without events and one point for one event", () => {
    expect(rankHistory(input([]))).toEqual([]);
    const pts = rankHistory(input(ev([win("b:1", "b:2")])));
    expect(pts).toHaveLength(1);
    expect(pts[0]).toMatchObject({ decision: 1, seq: 1 });
    expect(pts[0].order).toEqual(["b:1", "b:2"]);
  });

  it("is deterministic and independent of event order in the input", () => {
    const events = ev([win("b:1", "b:2"), win("b:2", "b:3"), win("b:3", "b:4"), win("b:5", "b:1")]);
    const a = rankHistory(input(events));
    expect(rankHistory(input(events))).toEqual(a);
    expect(rankHistory(input([...events].reverse()))).toEqual(a);
  });

  it("shows how decisions move ranks", () => {
    const pts = rankHistory(input(ev([win("b:1", "b:2"), win("b:2", "b:3"), win("b:3", "b:1"), win("b:3", "b:1")])));
    expect(pts.map((p) => p.decision)).toEqual([1, 2, 3, 4]);
    expect(pts[0].order.indexOf("b:1")).toBeLessThan(pts[0].order.indexOf("b:2"));
    expect(pts[3].order[0]).toBe("b:3");
  });

  it("does not make skips checkpoints but keeps them in the prefix", () => {
    const events = ev([win("b:1", "b:2"), { t: "skip", a: "b:3", b: "b:4" }, { t: "skipSide", key: "b:3", other: "b:5" }, win("b:2", "b:3")]);
    const pts = rankHistory(input(events));
    expect(pts.map((p) => p.seq)).toEqual([1, 4]);
    expect(pts.map((p) => p.decision)).toEqual([1, 2]);
    expect(pts.every((p) => p.action.t === "judge")).toBe(true);
  });

  it("follows manual placement and tier changes", () => {
    const events = ev([
      win("b:1", "b:2"),
      { t: "place", keys: ["b:2"], position: 1, targets: { "b:2": 2 }, order: ["b:2", "b:1"] },
      { t: "tier", keys: ["b:3"], tier: "S", before: null },
    ]);
    const pts = rankHistory(input(events));
    expect(pts.map((p) => p.action.t)).toEqual(["judge", "place", "tier"]);
    expect(pts[0].order).toEqual(["b:1", "b:2"]);
    expect(pts[1].order.slice(0, 2)).toEqual(["b:2", "b:1"]);
    expect(pts[2].order).toContain("b:3");
    expect(pts[2].order).not.toContain("b:4");
  });

  it("counts a tie as a checkpoint", () => {
    const pts = rankHistory(input(ev([win("b:1", "b:2"), { t: "judge", a: "b:3", b: "b:4", r: "tie" }])));
    expect(pts).toHaveLength(2);
    expect(pts[1].order).toEqual(expect.arrayContaining(["b:3", "b:4"]));
  });

  it("leaves a gap while a book is excluded and returns it on restore", () => {
    const events = ev([win("b:1", "b:2"), win("b:2", "b:3"), { t: "exclude", keys: ["b:2"] }, { t: "restore", keys: ["b:2"] }]);
    const pts = rankHistory(input(events));
    expect(pts[1].order).toContain("b:2");
    expect(pts[2].order).not.toContain("b:2");
    expect(pts[3].order).toContain("b:2");
  });

  it("lets a late undo change only later points", () => {
    const base = [win("b:1", "b:2"), win("b:2", "b:3"), win("b:3", "b:4"), win("b:4", "b:5")];
    const before = rankHistory(input(ev(base)));
    const withUndo = rankHistory(input(ev([...base, { t: "undo", ref: 4 }])));
    expect(withUndo).toHaveLength(5);
    expect(withUndo.slice(0, 4)).toEqual(before);
    expect(withUndo[4].action.t).toBe("undo");
    expect(withUndo[4].order).toEqual(before[2].order);
    expect(withUndo[4].order).not.toContain("b:5");
  });

  it("caps long histories at 32 evenly spaced points including both ends", () => {
    const members = keys(6);
    const actions: Action[] = Array.from({ length: 40 }, (_, i) => win(members[i % 6], members[(i + 1) % 6]));
    const events = ev(actions);
    const pts = rankHistory(input(events, members));
    expect(pts).toHaveLength(32);
    expect(pts[0].decision).toBe(1);
    expect(pts[31].decision).toBe(40);
    expect(pts.map((p) => p.decision)).toEqual(Array.from({ length: 32 }, (_, i) => Math.round((i * 39) / 31) + 1));
    expect(new Set(pts.map((p) => p.decision)).size).toBe(32);
  });

  it("keeps every checkpoint up to the cap", () => {
    expect(sampleIndices(32)).toHaveLength(32);
    expect(sampleIndices(33)).toHaveLength(32);
    expect(sampleIndices(33)[32 - 1]).toBe(32);
    expect(sampleIndices(2)).toEqual([0, 1]);
  });

  it("agrees at the end with a direct projection", () => {
    const members = keys(6);
    const events = ev([win("b:1", "b:2"), win("b:2", "b:3"), win("b:4", "b:3"), { t: "exclude", keys: ["b:5"] }, win("b:6", "b:1")]);
    const seeds: [string, number | null][] = [["b:6", 0.5], ["b:2", null]];
    const pts = rankHistory({ members, seeds, events, topN: 3 });
    const state = replay(events);
    const direct = project({ active: members.filter((k) => !state.excluded.has(k)), seeds: new Map(seeds), state, topN: 3, revision: 99, draws: 256 });
    expect(pts[pts.length - 1].order).toEqual(direct.projection.order);
  });
});
