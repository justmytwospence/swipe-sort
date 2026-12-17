import { describe, expect, it } from "vitest";
import { moveReview, pruneReview, reviewKeys } from "@/ui/tierReview";

const ordered = ["b:3", "b:1", "b:2", "b:4"];

describe("review queue", () => {
  it("filters chart order to differences by default, all ranked, or explicit picks", () => {
    expect(reviewKeys(ordered, ["b:2", "b:3"], [], "differences")).toEqual(["b:3", "b:2"]);
    expect(reviewKeys(ordered, ["b:2"], [], "all")).toEqual(ordered);
    expect(reviewKeys(ordered, ["b:2"], ["b:4", "b:1", "b:missing"], "differences")).toEqual(["b:1", "b:4"]);
    expect(reviewKeys(ordered, [], ["b:4"], "all")).toEqual(["b:4"]);
    expect(reviewKeys(ordered, [], [], "differences")).toEqual([]);
  });

  it("clamps browsing, completes after the last decision, and permits backtracking", () => {
    const start = { keys: ordered.slice(0, 2), index: 0 };
    expect(moveReview(start, -1, false)).toEqual(start);
    const last = moveReview(start, 1, false);
    expect(last.index).toBe(1);
    expect(moveReview(last, 1, false)).toEqual(last);
    const complete = moveReview(last, 1, true);
    expect(complete.index).toBe(2);
    expect(moveReview(complete, -1, false)).toEqual(last);
    expect(moveReview({ keys: [], index: 0 }, -1, false)).toEqual({ keys: [], index: 0 });
  });

  it("prunes missing keys without losing the current identity or restarting completion", () => {
    const review = { keys: ordered, index: 1 };
    expect(pruneReview(review, new Set(["b:1", "b:2", "b:4"]))).toEqual({ keys: ["b:1", "b:2", "b:4"], index: 0 });
    expect(pruneReview(review, new Set(["b:3", "b:2", "b:4"]))).toEqual({ keys: ["b:3", "b:2", "b:4"], index: 1 });
    expect(pruneReview({ keys: ordered, index: 4 }, new Set(["b:3", "b:2"]))).toEqual({ keys: ["b:3", "b:2"], index: 2 });
    expect(pruneReview(review, new Set())).toEqual({ keys: [], index: 0 });
  });
});
