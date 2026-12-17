// Rank history: the ranking as it stood after each decision, reconstructed from the evidence log.
// Each checkpoint is a replay of the event prefix fitted with today's members and starting scores,
// so it shows how decisions moved ranks, not archived snapshots of earlier library imports.

import { replay } from "@/domain/events";
import type { EntityKey, StoredEvent } from "@/domain/types";
import { project } from "./project";

export type HistoryInput = {
  members: EntityKey[];
  seeds: [EntityKey, number | null][];
  events: StoredEvent[];
  topN: number;
};

export type HistoryPoint = {
  /** 1-based position among all checkpoints, kept when the history is sampled. */
  decision: number;
  seq: number;
  at: string;
  /** Ranked books, best first, as the ranking list would show them after this event. */
  order: EntityKey[];
  action: StoredEvent["action"];
};

export const MAX_HISTORY_POINTS = 32;

/** Actions that change what the ranking shows. Skips add no evidence and are not checkpoints. */
const CHECKPOINTS = new Set<StoredEvent["action"]["t"]>(["judge", "tier", "place", "exclude", "restore", "undo"]);

/** Indices kept from `n` checkpoints: all of them up to the cap, else evenly spaced including both ends. */
export function sampleIndices(n: number, cap = MAX_HISTORY_POINTS): number[] {
  if (n <= cap) return Array.from({ length: n }, (_, i) => i);
  return Array.from({ length: cap }, (_, i) => Math.round((i * (n - 1)) / (cap - 1)));
}

export function rankHistory(input: HistoryInput): HistoryPoint[] {
  const sorted = [...input.events].sort((x, y) => x.seq - y.seq);
  const checkpoints = sorted.map((e, i) => ({ e, i })).filter(({ e }) => CHECKPOINTS.has(e.action.t));
  const seeds = new Map(input.seeds);
  return sampleIndices(checkpoints.length).map((k) => {
    const { e, i } = checkpoints[k];
    // Complete prefix, so undo events cancel the evidence they refer to.
    const state = replay(sorted.slice(0, i + 1));
    const active = input.members.filter((key) => !state.excluded.has(key));
    const { projection } = project({ active, seeds, state, topN: input.topN, revision: e.seq, draws: 0 });
    return { decision: k + 1, seq: e.seq, at: e.at, order: projection.order, action: e.action };
  });
}
