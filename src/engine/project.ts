// Turns a shelf's state into solver input, fits it and builds the displayed projection.
// Shared verbatim by the browser Worker and the server.

import type { ShelfState } from "@/domain/events";
import type { EntityEstimate, EntityKey, Projection, Tier } from "@/domain/types";
import { ENGINE_VERSION, FitInput, PRIOR_SD, TIER_THRESHOLDS, tierFor, tierIndex } from "./model";
import { Fit, fitPosterior, hashSeed, rankStats } from "./posterior";
import { directCounts } from "./insights";

export type ProjectArgs = {
  /** Active (member, not excluded) competitors. */
  active: EntityKey[];
  /** Seed prior mean per competitor, when the shelf has one. */
  seeds: Map<EntityKey, number | null>;
  state: ShelfState;
  topN: number;
  revision: number;
  draws?: number;
  warmStart?: Map<EntityKey, number>;
};

export type Built = { input: FitInput; keys: EntityKey[]; index: Map<EntityKey, number>; placed: boolean[]; counts: number[] };

export function buildInput(args: Pick<ProjectArgs, "active" | "seeds" | "state">): Built {
  const keys = [...args.active];
  const index = new Map(keys.map((k, i) => [k, i]));
  const n = keys.length;
  const priorMean = new Float64Array(n);
  const priorSd = new Float64Array(n).fill(PRIOR_SD);
  const tiers = new Int8Array(n).fill(-1);
  const targets = new Float64Array(n).fill(NaN);
  const placed = new Array<boolean>(n).fill(false);
  const counts = new Array<number>(n).fill(0);
  keys.forEach((k, i) => {
    const s = args.seeds.get(k);
    if (s != null && Number.isFinite(s)) {
      priorMean[i] = s;
      placed[i] = true;
    }
    const t = args.state.tiers.get(k);
    if (t) {
      tiers[i] = tierIndex(t as Tier);
      placed[i] = true;
    }
    const target = args.state.targets.get(k);
    if (target != null) {
      targets[i] = target;
      placed[i] = true;
    }
  });
  const agg = new Map<string, { i: number; j: number; wi: number; wj: number; ties: number }>();
  for (const j of args.state.judgments) {
    const a = index.get(j.a), b = index.get(j.b);
    if (a == null || b == null || a === b) continue;
    const [i, jj] = a < b ? [a, b] : [b, a];
    const id = `${i}:${jj}`;
    let p = agg.get(id);
    if (!p) agg.set(id, (p = { i, j: jj, wi: 0, wj: 0, ties: 0 }));
    if (j.r === "tie") p.ties++;
    else {
      const winner = j.r === "a" ? a : b;
      if (winner === i) p.wi++;
      else p.wj++;
    }
    placed[a] = placed[b] = true;
    counts[a]++;
    counts[b]++;
  }
  return { input: { n, priorMean, priorSd, pairs: [...agg.values()], tiers, targets }, keys, index, placed, counts };
}

export type Projected = { projection: Projection; fit: Fit; built: Built };

export function project(args: ProjectArgs): Projected {
  const built = buildInput(args);
  const { keys, placed } = built;
  const warm = args.warmStart ? Float64Array.from(keys, (k) => args.warmStart!.get(k) ?? 0) : undefined;
  const fit = fitPosterior(built.input, { draws: args.draws ?? 256, seed: hashSeed(ENGINE_VERSION, args.revision, keys.length), warmStart: warm });
  const placedIdx = keys.map((_, i) => i).filter((i) => placed[i]);
  const topN = Math.max(1, Math.min(args.topN, Math.max(1, placedIdx.length - 1)));
  const stats = rankStats(fit, placedIdx, topN);
  const byMean = placedIdx.slice().sort((x, y) => fit.mean[y] - fit.mean[x] || keys[x].localeCompare(keys[y]));
  let order = byMean.map((i) => keys[i]);
  let manualOrder = false;
  if (args.state.manualOrder) {
    const placedSet = new Set(order);
    const manual = args.state.manualOrder.filter((k) => placedSet.has(k));
    const seen = new Set(manual);
    order = [...manual, ...order.filter((k) => !seen.has(k))];
    manualOrder = true;
  }
  const estimates: Record<EntityKey, EntityEstimate> = {};
  const displayRank = new Map(order.map((k, i) => [k, i + 1]));
  keys.forEach((k, i) => {
    const mean = fit.mean[i], sd = fit.sd[i];
    const lo90 = mean - 1.645 * sd, hi90 = mean + 1.645 * sd;
    estimates[k] = {
      key: k,
      mean,
      sd,
      rank: displayRank.get(k) ?? 0,
      lo: placed[i] ? stats.lo[i] : 0,
      hi: placed[i] ? stats.hi[i] : 0,
      pTop: placed[i] ? stats.pTop[i] : 0,
      placed: placed[i],
      suggested: placed[i] ? (tierFor(mean) as Tier) : null,
      boundary: placed[i] && TIER_THRESHOLDS.some((c) => lo90 < c && hi90 > c),
    };
  });
  return {
    projection: {
      revision: args.revision,
      engine: ENGINE_VERSION,
      topN,
      order,
      unplaced: keys.filter((_, i) => !placed[i]),
      estimates,
      manualOrder,
    },
    fit,
    built,
  };
}

export { directCounts };
