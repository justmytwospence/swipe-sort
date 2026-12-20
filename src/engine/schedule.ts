// Chooses the next comparison: expected information gain over posterior draws, weighted by the
// session goal, under round constraints (no repeats, skipped sides, recency, coverage).

import { pairId } from "@/domain/events";
import type { EntityKey, Goal, Prompt } from "@/domain/types";
import { outcomeProbs } from "./model";
import type { Fit } from "./posterior";
import { hashSeed, rng } from "./posterior";

export const MAX_CANDIDATES = 512;
/** Slots of the candidate pool reserved for challengers to the previous winner. */
const WINNER_SLOTS = 32;
const PLAN_DRAWS = 64;

/** A retained winner must offer at least this share of the best fresh pair's expected information gain. */
export const MIN_RETAINED_GAIN_RATIO = 0.9;

/** Whether to keep the winner: raw positive gain, inclusive threshold (the epsilon absorbs float rounding at exactly 90%). */
export function preferRetention(retained: number, fresh: number): boolean {
  if (!(retained > 0)) return false;
  return retained + 1e-12 >= MIN_RETAINED_GAIN_RATIO * fresh;
}

export type ScheduleArgs = {
  keys: EntityKey[];
  fit: Fit;
  /** Direct comparison counts per index. */
  counts: number[];
  goal: Exclude<Goal, "quick">;
  focus: EntityKey | null;
  topN: number;
  round: { count: number; seen: string[]; skippedSides: EntityKey[]; recent: EntityKey[]; winnerSide?: "a" | "b" | null };
  seed: number;
  /** Only these may be asked about (a round within one tier); the fit still spans every key. */
  eligibleKeys?: ReadonlySet<EntityKey>;
};

const entropy = (p: [number, number, number]) => {
  let h = 0;
  for (const x of p) if (x > 1e-12) h -= x * Math.log(x);
  return h;
};

/** Expected information gain of asking (i, j). */
export function informationGain(fit: Fit, i: number, j: number): number {
  const S = Math.min(PLAN_DRAWS, fit.nDraws);
  if (!S) return entropy(outcomeProbs(fit.mean[i] - fit.mean[j]));
  let ma = 0, mt = 0, mb = 0, mh = 0;
  for (let s = 0; s < S; s++) {
    const off = s * fit.n;
    const p = outcomeProbs(fit.draws[off + i] - fit.draws[off + j]);
    ma += p[0];
    mt += p[1];
    mb += p[2];
    mh += entropy(p);
  }
  return entropy([ma / S, mt / S, mb / S]) - mh / S;
}

/** Probability of being in the top N among `eligible`, from planning draws. */
function topProbs(fit: Fit, eligible: number[], topN: number): Map<number, number> {
  const S = Math.min(PLAN_DRAWS, fit.nDraws);
  const p = new Map<number, number>(eligible.map((i) => [i, 0]));
  if (!S) {
    const order = eligible.slice().sort((x, y) => fit.mean[y] - fit.mean[x]);
    order.forEach((i, r) => p.set(i, r < topN ? 1 : 0));
    return p;
  }
  const tmp = eligible.map((i) => ({ i, v: 0 }));
  for (let s = 0; s < S; s++) {
    const off = s * fit.n;
    for (const t of tmp) t.v = fit.draws[off + t.i];
    tmp.sort((a, b) => b.v - a.v);
    for (let r = 0; r < Math.min(topN, tmp.length); r++) p.set(tmp[r].i, p.get(tmp[r].i)! + 1 / S);
  }
  return p;
}

export function next(args: ScheduleArgs): Prompt | null {
  const { keys, fit, counts, round } = args;
  const rand = rng(args.seed);
  const skipped = new Set(round.skippedSides);
  const allowed = (i: number) => !skipped.has(keys[i]) && (!args.eligibleKeys || args.eligibleKeys.has(keys[i]));
  const eligible = keys.map((_, i) => i).filter(allowed);
  if (eligible.length < 2) return null;
  const seen = new Set(round.seen);
  const ok = (i: number, j: number) => i !== j && !seen.has(pairId(keys[i], keys[j]));
  const order = eligible.slice().sort((x, y) => fit.mean[y] - fit.mean[x] || x - y);
  const pos = new Map(order.map((i, r) => [i, r]));

  // Continue only: the previous decisive winner, kept in its original slot when still competitive.
  let winnerIdx = -1;
  if (args.goal === "continue" && round.winnerSide && round.recent.length === 2) {
    const i = keys.indexOf(round.recent[round.winnerSide === "a" ? 0 : 1]);
    if (i >= 0 && allowed(i)) winnerIdx = i;
  }
  const challengers: number[] = [];
  if (winnerIdx >= 0) {
    const wr = pos.get(winnerIdx)!;
    const byKey = (x: number, y: number) => (keys[x] < keys[y] ? -1 : keys[x] > keys[y] ? 1 : 0);
    const pool = eligible.filter((j) => ok(winnerIdx, j));
    const chosen = new Set<number>();
    const nearest = pool.slice().sort((x, y) => Math.abs(pos.get(x)! - wr) - Math.abs(pos.get(y)! - wr) || byKey(x, y));
    for (const j of nearest.slice(0, 16)) chosen.add(j);
    for (const j of pool.slice().sort((x, y) => counts[x] - counts[y] || byKey(x, y)).slice(0, 8)) chosen.add(j);
    const wrand = rng(hashSeed("winner", args.seed));
    const rest = pool.filter((j) => !chosen.has(j)).sort(byKey);
    for (let k = 0; k < 8 && rest.length; k++) chosen.add(rest.splice(Math.floor(wrand() * rest.length), 1)[0]);
    // Duplicates between the groups leave vacancies, filled from the nearest remaining.
    for (const j of nearest) {
      if (chosen.size >= Math.min(WINNER_SLOTS, pool.length)) break;
      chosen.add(j);
    }
    challengers.push(...chosen);
  }

  const cand = new Map<string, [number, number]>();
  let cap = MAX_CANDIDATES - challengers.length;
  const add = (i: number, j: number) => {
    if (cand.size >= cap || !ok(i, j)) return;
    const id = i < j ? `${i}:${j}` : `${j}:${i}`;
    if (!cand.has(id)) cand.set(id, i < j ? [i, j] : [j, i]);
  };
  const pick = () => eligible[Math.floor(rand() * eligible.length)];

  let focusIdx = -1;
  let top: Map<number, number> | null = null;
  if (args.goal === "focus") {
    focusIdx = args.focus ? keys.indexOf(args.focus) : -1;
    if (focusIdx < 0 || skipped.has(keys[focusIdx])) return null;
    const r = pos.get(focusIdx)!;
    for (let d = 1; d <= 10; d++) {
      if (order[r - d] != null) add(focusIdx, order[r - d]);
      if (order[r + d] != null) add(focusIdx, order[r + d]);
    }
    for (let k = 0; k < 12; k++) add(focusIdx, pick());
    for (const j of eligible) add(focusIdx, j);
  } else {
    if (args.goal === "top") {
      top = topProbs(fit, eligible, args.topN);
      const contenders = order.filter((i) => {
        const p = top!.get(i)!;
        return p > 0.03 && p < 0.97;
      });
      const n = args.topN;
      for (let r = Math.max(0, n - 4); r < Math.min(order.length, n + 4); r++) if (!contenders.includes(order[r])) contenders.push(order[r]);
      for (let a = 0; a < contenders.length; a++) for (let b = a + 1; b < contenders.length; b++) add(contenders[a], contenders[b]);
      const head = order.slice(0, n);
      for (let a = 0; a < head.length; a++) for (let b = a + 1; b < Math.min(head.length, a + 3); b++) add(head[a], head[b]);
    }
    for (let r = 0; r < order.length - 1; r++) {
      add(order[r], order[r + 1]);
      if (order[r + 2] != null) add(order[r], order[r + 2]);
    }
    const thin = eligible.slice().sort((x, y) => counts[x] - counts[y] || x - y).slice(0, 24);
    for (const i of thin) {
      const r = pos.get(i)!;
      if (order[r - 1] != null) add(i, order[r - 1]);
      if (order[r + 1] != null) add(i, order[r + 1]);
      add(i, pick());
      add(i, pick());
    }
    for (let k = 0; k < 96; k++) add(pick(), pick());
  }
  cap = MAX_CANDIDATES;
  for (const j of challengers) add(winnerIdx, j);
  // Exhaustive fallback for small shelves (or when everything nearby was asked).
  if (cand.size < 8) for (let a = 0; a < eligible.length && cand.size < MAX_CANDIDATES; a++) for (let b = a + 1; b < eligible.length; b++) add(eligible[a], eligible[b]);
  if (!cand.size) return null;

  let pairs = [...cand.values()];
  // Coverage: every fifth prompt of Continue, prefer the least-compared competitors.
  if (args.goal === "continue" && round.count % 5 === 4) {
    const minCount = Math.min(...eligible.map((i) => counts[i]));
    const low = pairs.filter(([i, j]) => counts[i] === minCount || counts[j] === minCount);
    if (low.length) pairs = low;
  }
  const recent = new Set(round.recent);
  const fresh = pairs.filter(([i, j]) => !recent.has(keys[i]) && !recent.has(keys[j]));
  let retained: [number, number][] = [];
  if (winnerIdx >= 0) {
    // Scored as its own class: the fresh filter below would otherwise always discard it.
    retained = pairs.filter(([i, j]) => i === winnerIdx || j === winnerIdx);
    if (retained.length || fresh.length) {
      const bestOf = (set: [number, number][]) => {
        let pair: [number, number] | null = null;
        let gain = -Infinity;
        let score = -Infinity;
        for (const [i, j] of set) {
          const g = informationGain(fit, i, j);
          const sc = g + rand() * 1e-9;
          if (sc > score) {
            score = sc;
            gain = g;
            pair = [i, j];
          }
        }
        return { pair, gain };
      };
      const keep = bestOf(retained);
      const other = bestOf(fresh);
      if (keep.pair && (!other.pair || preferRetention(keep.gain, other.gain))) {
        const [i, j] = keep.pair;
        const c = i === winnerIdx ? j : i;
        return round.winnerSide === "a" ? { a: keys[winnerIdx], b: keys[c] } : { a: keys[c], b: keys[winnerIdx] };
      }
      const [i, j] = other.pair!;
      return rand() < 0.5 ? { a: keys[i], b: keys[j] } : { a: keys[j], b: keys[i] };
    }
  } else if (fresh.length) pairs = fresh;
  else if (args.goal === "focus") {
    const partial = pairs.filter(([i, j]) => !recent.has(keys[i === focusIdx ? j : i]));
    if (partial.length) pairs = partial;
  }

  let best: [number, number] | null = null;
  let bestScore = -Infinity;
  for (const [i, j] of pairs) {
    let score = informationGain(fit, i, j);
    if (top) {
      const ui = top.get(i)!, uj = top.get(j)!;
      const membership = ui * (1 - ui) + uj * (1 - uj);
      const within = ui > 0.5 && uj > 0.5 ? 0.15 : 0;
      score *= membership + within + 1e-3;
    }
    score += rand() * 1e-9;
    if (score > bestScore) {
      bestScore = score;
      best = [i, j];
    }
  }
  if (!best) return null;
  const [i, j] = rand() < 0.5 ? best : [best[1], best[0]];
  return { a: keys[i], b: keys[j] };
}

export const scheduleSeed = (revision: number, count: number, shelf: string) => hashSeed("schedule", shelf, revision, count);
