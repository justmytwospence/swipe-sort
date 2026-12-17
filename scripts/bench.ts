// Seeded simulation: adaptive scheduling (with and without winner continuity) vs random pairing on synthetic readers.
// `pnpm bench` — prints medians per scenario and the 1,000-book latency smoke test.

import { replay, pairId } from "../src/domain/events";
import type { Action, StoredEvent } from "../src/domain/types";
import { outcomeProbs, ratingPrior } from "../src/engine/model";
import { hashSeed, normal, rankStats, rng } from "../src/engine/posterior";
import { project } from "../src/engine/project";
import { next } from "../src/engine/schedule";

type Scenario = "fresh" | "ratings" | "misleading" | "noisy";
/** `fresh-pair` is the control: Continue as it was before winner continuity (no winner metadata). */
type Strategy = "random" | "fresh-pair" | "continue" | "top";
const STRATEGIES: Strategy[] = ["random", "fresh-pair", "continue", "top"];

const READERS = Number(process.env.BENCH_READERS ?? 20);
const SIZES = (process.env.BENCH_SIZES ?? "50,250").split(",").map(Number);
const SCENARIOS: Scenario[] = ["fresh", "ratings", "misleading", "noisy"];
const TOP = 10;
/**
 * SIMULATION ASSUMPTION, not a measurement: a retained comparison (the previous winner shown again on
 * the same side) is modeled as taking 15% less time than a fresh one. Real recall speed, fatigue and side
 * bias are unknown; this only turns the retention rate into an equal-time comparison.
 */
const RETAINED_TIME = 0.85;

function median(xs: number[]): number {
  const s = xs.slice().sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
}
const pct = (xs: number[], p: number) => xs.slice().sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))];

type Quality = { kendall: number; recall: number; coverage: number; steps: number };

function simulate(n: number, scenario: Scenario, strategy: Strategy, reader: number) {
  const rand = rng(hashSeed("reader", n, scenario, reader));
  const gauss = normal(rand);
  const keys = Array.from({ length: n }, (_, i) => `b:${i + 1}`);
  const truth = keys.map(() => 1.4 * gauss());
  const seeds = new Map<string, number | null>();
  if (scenario === "ratings" || scenario === "misleading") {
    keys.forEach((k, i) => {
      const signal = scenario === "ratings" ? truth[i] : -0.5 * truth[i];
      const stars = Math.max(0.5, Math.min(5, Math.round((3.5 + signal / 0.9 + 0.6 * gauss()) * 2) / 2));
      seeds.set(k, ratingPrior(stars));
    });
  }
  // Response noise comes from a per-step stream, so every strategy faces the same noise model and draws.
  const respond = (a: number, b: number, step: number): "a" | "b" | "tie" => {
    const noise = rng(hashSeed("response", n, scenario, reader, step));
    if (scenario === "noisy" && noise() < 0.15) return noise() < 0.3 ? "tie" : noise() < 0.5 ? "a" : "b";
    const [pa, pt] = outcomeProbs(truth[a] - truth[b]);
    const u = noise();
    return u < pa ? "a" : u < pa + pt ? "tie" : "b";
  };
  const budget = 3 * n;
  const retains = strategy === "continue" || strategy === "fresh-pair";
  const refitEvery = retains || n <= 60 ? 1 : 10;
  const events: StoredEvent[] = [];
  const counts = keys.map(() => 0);
  const index = new Map(keys.map((k, i) => [k, i]));
  let round = { count: 0, seen: [] as string[], skippedSides: [] as string[], recent: [] as string[], winnerSide: null as "a" | "b" | null };
  let fitted = project({ active: keys, seeds, state: replay(events), topN: TOP, revision: 0, draws: 64 });
  const repeats = new Set<string>();
  let repeatCount = 0;
  const latencies: number[] = [];
  // Observed continuity, measured the same way for every strategy.
  let transitions = 0, retained = 0, run = 0, longest = 0, elapsed = 0, elapsedAtFixed = 0;
  const firstTen = new Set<string>();
  let lastWinner: { key: string; side: "a" | "b" } | null = null;

  const evaluate = (steps: number, revision: number): Quality => {
    const final = project({ active: keys, seeds, state: replay(events), topN: TOP, revision, draws: 256 });
    const mean = keys.map((_, i) => final.fit.mean[i]);
    let disagree = 0, total = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      if (truth[i] === truth[j]) continue;
      total++;
      if (Math.sign(truth[i] - truth[j]) !== Math.sign(mean[i] - mean[j])) disagree++;
    }
    const trueTop = new Set(keys.map((_, i) => i).sort((x, y) => truth[y] - truth[x]).slice(0, TOP));
    const estTop = keys.map((_, i) => i).sort((x, y) => mean[y] - mean[x]).slice(0, TOP);
    const recall = estTop.filter((i) => trueTop.has(i)).length / TOP;
    const all = keys.map((_, i) => i);
    const stats = rankStats(final.fit, all, TOP);
    const trueRank = new Map(all.slice().sort((x, y) => truth[y] - truth[x]).map((i, r) => [i, r + 1]));
    const covered = all.filter((i) => trueRank.get(i)! >= stats.lo[i] && trueRank.get(i)! <= stats.hi[i]).length / n;
    return { kendall: disagree / total, recall, coverage: covered, steps };
  };

  // Fixed count: exactly 3N judgments. Equal time: keep going until 3N fresh-decision units of modeled time are used.
  let fixed: Quality | null = null;
  for (let step = 0; ; step++) {
    if (step === budget) {
      fixed = evaluate(budget, budget);
      elapsedAtFixed = elapsed;
    }
    if (step >= budget && elapsed >= budget) break;
    if (step % 10 === 0) {
      round = { count: 0, seen: [], skippedSides: [], recent: [], winnerSide: null };
      lastWinner = null;
    }
    let a: number, b: number;
    if (strategy === "random") {
      do {
        a = Math.floor(rand() * n);
        b = Math.floor(rand() * n);
      } while (a === b || round.seen.includes(pairId(keys[a], keys[b])));
    } else {
      if (step % refitEvery === 0) fitted = project({ active: keys, seeds, state: replay(events), topN: TOP, revision: step, draws: 64, warmStart: new Map(keys.map((k, i) => [k, fitted.fit.mean[i]])) });
      const t0 = performance.now();
      const p = next({ keys, fit: fitted.fit, counts, goal: strategy === "top" ? "top" : "continue", focus: null, topN: TOP, round: strategy === "continue" ? round : { ...round, winnerSide: undefined }, seed: hashSeed(reader, step) })!;
      latencies.push(performance.now() - t0);
      a = index.get(p.a)!;
      b = index.get(p.b)!;
    }
    // Continuity: did the previous decisive winner come back on the same side?
    const inRound = step % 10 !== 0;
    const keep = !!lastWinner && (lastWinner.side === "a" ? keys[a] : keys[b]) === lastWinner.key;
    if (inRound) transitions++;
    if (keep) retained++;
    run = keep ? run + 1 : 1;
    longest = Math.max(longest, run);
    elapsed += keep ? RETAINED_TIME : 1;
    if (step < 10) firstTen.add(keys[a]).add(keys[b]);

    const id = pairId(keys[a], keys[b]);
    if (repeats.has(id)) repeatCount++;
    repeats.add(id);
    const r = respond(a, b, step);
    const action: Action = { t: "judge", a: keys[a], b: keys[b], r };
    events.push({ seq: step + 1, actionId: String(step), action, at: "" });
    counts[a]++;
    counts[b]++;
    round = { count: round.count + 1, seen: [...round.seen, id], skippedSides: [], recent: [keys[a], keys[b]], winnerSide: r === "tie" ? null : r };
    lastWinner = r === "tie" ? null : { key: r === "a" ? keys[a] : keys[b], side: r };
  }
  const equalTime = events.length === budget ? fixed! : evaluate(events.length, events.length);
  return {
    fixed: fixed!,
    equalTime,
    repeats: repeatCount / budget,
    latencies,
    retention: transitions ? retained / transitions : 0,
    longest,
    seenAfterTen: firstTen.size,
    modeledTime: elapsedAtFixed,
  };
}

function row(cells: (string | number)[]) {
  console.log(cells.map((c, i) => String(typeof c === "number" ? c.toFixed(3) : c).padEnd(i === 0 ? 22 : 11)).join(""));
}

type Result = ReturnType<typeof simulate>;
let failures = 0;
console.log(`SwipeSort ranking benchmark · ${READERS} readers · 3N judgments · top ${TOP}`);
console.log(`fresh-pair = Continue without winner metadata (control); continue = same-side winner retention (>= 90% of best fresh gain).`);
console.log(`model-t / equal-time columns assume a retained comparison takes ${Math.round((1 - RETAINED_TIME) * 100)}% less time than a fresh one: a SIMULATION ASSUMPTION, not measured speed.\n`);
row(["scenario", "strategy", "kendall", "top10", "cover90", "repeats", "p95 ms", "retained", "longest", "seen@10", "model-t/N"]);
for (const n of SIZES) {
  for (const scenario of SCENARIOS) {
    const results = Object.fromEntries(STRATEGIES.map((s) => [s, [] as Result[]])) as Record<Strategy, Result[]>;
    for (let r = 0; r < READERS; r++) for (const s of STRATEGIES) results[s].push(simulate(n, scenario, s, r));
    for (const s of STRATEGIES) {
      const rs = results[s];
      const lat = rs.flatMap((x) => x.latencies);
      row([
        `${scenario} n=${n}`,
        s,
        median(rs.map((x) => x.fixed.kendall)),
        median(rs.map((x) => x.fixed.recall)),
        median(rs.map((x) => x.fixed.coverage)),
        median(rs.map((x) => x.repeats)),
        lat.length ? pct(lat, 0.95) : "-",
        median(rs.map((x) => x.retention)),
        median(rs.map((x) => x.longest)),
        median(rs.map((x) => x.seenAfterTen)),
        median(rs.map((x) => x.modeledTime)) / n,
      ]);
    }
    console.log(`  equal modeled time (3N fresh-decision units; assumption: ${Math.round((1 - RETAINED_TIME) * 100)}% saving per retained comparison)`);
    for (const s of ["fresh-pair", "continue"] as Strategy[]) {
      const rs = results[s];
      row([`  ${scenario} n=${n}`, s, median(rs.map((x) => x.equalTime.kendall)), median(rs.map((x) => x.equalTime.recall)), median(rs.map((x) => x.equalTime.coverage)), `steps/N ${(median(rs.map((x) => x.equalTime.steps)) / n).toFixed(2)}`]);
    }
    const fk = median(results["fresh-pair"].map((x) => x.fixed.kendall)), ck = median(results.continue.map((x) => x.fixed.kendall));
    const fe = median(results["fresh-pair"].map((x) => x.equalTime.kendall)), ce = median(results.continue.map((x) => x.equalTime.kendall));
    const ft = median(results["fresh-pair"].map((x) => x.fixed.recall)), ct = median(results.continue.map((x) => x.fixed.recall));
    console.log(`  continue vs fresh-pair: fixed-count kendall ${(ck - fk >= 0 ? "+" : "") + (ck - fk).toFixed(4)}${ck > fk + 1e-9 ? " REGRESSION" : ""} · equal-time kendall ${(ce - fe >= 0 ? "+" : "") + (ce - fe).toFixed(4)}${ce > fe + 1e-9 ? " REGRESSION" : ""} · fixed-count top10 recall ${(ct - ft >= 0 ? "+" : "") + (ct - ft).toFixed(3)}${ct < ft - 1e-9 ? " REGRESSION" : ""} (kendall: lower is better)`);
    if (scenario === "fresh") {
      const kc = median(results.continue.map((x) => x.fixed.kendall)), kr = median(results.random.map((x) => x.fixed.kendall));
      const tc = median(results.top.map((x) => x.fixed.recall)), tr = median(results.random.map((x) => x.fixed.recall));
      const cov = median(results.continue.map((x) => x.fixed.coverage));
      const okK = kc < kr, okT = tc > tr, okC = cov >= 0.8 && cov <= 0.98;
      console.log(`  check n=${n}: continue kendall ${okK ? "beats" : "DOES NOT beat"} random · top-N recall ${okT ? "beats" : "DOES NOT beat"} random · coverage ${okC ? "within" : "OUTSIDE"} 80-98%`);
      if (!okK || !okT) failures++;
      if (!okC) console.log("  -> numeric 90% ranges should be suppressed until calibrated");
    }
  }
  console.log("");
}

// Latency smoke test at 1,000 books.
{
  const n = 1000;
  const rand = rng(99);
  const keys = Array.from({ length: n }, (_, i) => `b:${i + 1}`);
  const events: StoredEvent[] = [];
  for (let i = 0; i < 3000; i++) {
    const a = Math.floor(rand() * n), b = (a + 1 + Math.floor(rand() * (n - 1))) % n;
    events.push({ seq: i + 1, actionId: String(i), at: "", action: { t: "judge", a: keys[a], b: keys[b], r: rand() < 0.5 ? "a" : "b" } });
  }
  const t0 = performance.now();
  const fitted = project({ active: keys, seeds: new Map(), state: replay(events), topN: TOP, revision: 1, draws: 64 });
  const fitMs = performance.now() - t0;
  const t1 = performance.now();
  project({ active: keys, seeds: new Map(), state: replay(events), topN: TOP, revision: 1, draws: 256 });
  const displayMs = performance.now() - t1;
  // Top N, Continue as before, and Continue with a retained winner (alternating winner sides).
  const lat: number[] = [];
  const retainedLat: number[] = [];
  for (let i = 0; i < 60; i++) {
    const kind = i % 3;
    const side = i % 2 ? "a" : "b";
    const t = performance.now();
    next({
      keys,
      fit: fitted.fit,
      counts: fitted.built.counts,
      goal: kind === 0 ? "top" : "continue",
      focus: null,
      topN: TOP,
      round: { count: i % 10, seen: [], skippedSides: [], recent: kind === 2 ? [keys[i], keys[i + 1]] : [], winnerSide: kind === 2 ? side : null },
      seed: i,
    });
    const ms = performance.now() - t;
    lat.push(ms);
    if (kind === 2) retainedLat.push(ms);
  }
  const p95 = pct(lat, 0.95);
  const pr = pct(retainedLat, 0.95);
  console.log(`1,000 books / 3,000 judgments: planning fit ${fitMs.toFixed(0)} ms · display fit ${displayMs.toFixed(0)} ms · next-pair p95 ${p95.toFixed(1)} ms (retained-winner path p95 ${pr.toFixed(1)} ms) ${Math.max(p95, pr) < 100 ? "(target met)" : "(ABOVE 100 ms target)"}`);
}

process.exitCode = failures ? 1 : 0;
