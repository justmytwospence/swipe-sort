// The browser-side engine call, shared by the Worker and the in-thread fallback.

import { replay } from "@/domain/events";
import { eligibleForRound } from "@/domain/round";
import type { EntityKey, Goal, Projection, Prompt, Round, StoredEvent } from "@/domain/types";
import { project } from "@/engine/project";
import { next, scheduleSeed } from "@/engine/schedule";

export type ComputeRequest = {
  id: number;
  shelfId: string;
  revision: number;
  active: EntityKey[];
  seeds: [EntityKey, number | null][];
  events: StoredEvent[];
  topN: number;
  /** When set, also choose the next prompt for this round. */
  round: Pick<Round, "goal" | "focus" | "topN" | "count" | "seen" | "skippedSides" | "recent" | "winnerSide" | "recap" | "compareTier"> | null;
  warm: [EntityKey, number][] | null;
};

export type ComputeResult =
  | { id: number; phase: "plan"; revision: number; prompt: Prompt | null; projection: Projection }
  | { id: number; phase: "display"; revision: number; projection: Projection }
  | { id: number; phase: "error"; revision: number; message: string };

export function compute(req: ComputeRequest, emit: (r: ComputeResult) => void): void {
  try {
    const state = replay(req.events);
    const seeds = new Map(req.seeds);
    const warmStart = req.warm ? new Map(req.warm) : undefined;
    const plan = project({ active: req.active, seeds, state, topN: req.topN, revision: req.revision, draws: 64, warmStart });
    let prompt: Prompt | null = null;
    const r = req.round;
    if (r && r.goal !== "quick" && !r.recap && r.count < 10) {
      prompt = next({
        keys: plan.built.keys,
        fit: plan.fit,
        counts: plan.built.counts,
        goal: r.goal as Exclude<Goal, "quick">,
        focus: r.focus,
        topN: r.topN,
        round: r,
        seed: scheduleSeed(req.revision, r.count, req.shelfId),
        eligibleKeys: r.compareTier ? eligibleForRound(r, req.active, state.tiers) : undefined,
      });
    }
    emit({ id: req.id, phase: "plan", revision: req.revision, prompt, projection: plan.projection });
    const display = project({ active: req.active, seeds, state, topN: req.topN, revision: req.revision, draws: 256, warmStart: new Map(plan.built.keys.map((k, i) => [k, plan.fit.mean[i]])) });
    emit({ id: req.id, phase: "display", revision: req.revision, projection: display.projection });
  } catch (e) {
    emit({ id: req.id, phase: "error", revision: req.revision, message: e instanceof Error ? e.message : "Ranking failed" });
  }
}
