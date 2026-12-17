// MAP fit by damped Newton with sparse PCG solves, then a Laplace approximation whose
// correlated draws are produced without ever forming a dense n×n matrix.

import { FitInput, PLACEMENT_SD, gaussTerm, pairTerm, tierTerm } from "./model";

export type Fit = {
  n: number;
  mean: Float64Array;
  /** Marginal sd estimate per item (from draws). */
  sd: Float64Array;
  /** Draws × n, row-major: draws[s * n + i]. */
  draws: Float64Array;
  nDraws: number;
  iterations: number;
  converged: boolean;
};

export class FitError extends Error {}

const TOL = 1e-5;
const MAX_OUTER = 25;

type Curv = { diag: Float64Array; w: Float64Array };

function evaluate(input: FitInput, theta: Float64Array, wantCurv: boolean): { f: number; grad: Float64Array; curv: Curv | null } {
  const { n, pairs } = input;
  const grad = new Float64Array(n);
  const diag = wantCurv ? new Float64Array(n) : null;
  const w = wantCurv ? new Float64Array(pairs.length) : null;
  let f = 0;
  for (let i = 0; i < n; i++) {
    const p = gaussTerm(theta[i], input.priorMean[i], input.priorSd[i]);
    f += p.f;
    grad[i] += p.g;
    if (diag) diag[i] += p.h;
    const k = input.tiers[i];
    if (k >= 0) {
      const t = tierTerm(theta[i], k);
      f += t.f;
      grad[i] += t.g;
      if (diag) diag[i] += t.h;
    }
    const target = input.targets[i];
    if (!Number.isNaN(target)) {
      const t = gaussTerm(theta[i], target, PLACEMENT_SD);
      f += t.f;
      grad[i] += t.g;
      if (diag) diag[i] += t.h;
    }
  }
  for (let e = 0; e < pairs.length; e++) {
    const { i, j, wi, wj, ties } = pairs[e];
    const t = pairTerm(theta[i] - theta[j], wi, wj, ties);
    f += t.f;
    grad[i] += t.g;
    grad[j] -= t.g;
    if (w) w[e] = t.h;
  }
  return { f, grad, curv: diag && w ? { diag, w } : null };
}

/** y = H x for H = diag + Σ_e w_e (e_i − e_j)(e_i − e_j)ᵀ. */
function matvec(input: FitInput, c: Curv, x: Float64Array, y: Float64Array) {
  const { n, pairs } = input;
  for (let i = 0; i < n; i++) y[i] = c.diag[i] * x[i];
  for (let e = 0; e < pairs.length; e++) {
    const { i, j } = pairs[e];
    const t = c.w[e] * (x[i] - x[j]);
    y[i] += t;
    y[j] -= t;
  }
}

/** Jacobi-preconditioned conjugate gradient for H x = b. */
export function pcg(input: FitInput, c: Curv, b: Float64Array, x0?: Float64Array, tol = 1e-8, maxIter = 400): Float64Array {
  const n = input.n;
  const pre = new Float64Array(n);
  for (let i = 0; i < n; i++) pre[i] = c.diag[i];
  for (let e = 0; e < input.pairs.length; e++) {
    pre[input.pairs[e].i] += c.w[e];
    pre[input.pairs[e].j] += c.w[e];
  }
  for (let i = 0; i < n; i++) pre[i] = pre[i] > 0 ? 1 / pre[i] : 1;
  const x = x0 ? Float64Array.from(x0) : new Float64Array(n);
  const r = new Float64Array(n);
  const Ap = new Float64Array(n);
  matvec(input, c, x, Ap);
  let bnorm = 0;
  for (let i = 0; i < n; i++) {
    r[i] = b[i] - Ap[i];
    bnorm += b[i] * b[i];
  }
  bnorm = Math.sqrt(bnorm) || 1;
  const z = new Float64Array(n);
  for (let i = 0; i < n; i++) z[i] = pre[i] * r[i];
  const p = Float64Array.from(z);
  let rz = 0;
  for (let i = 0; i < n; i++) rz += r[i] * z[i];
  for (let it = 0; it < maxIter; it++) {
    let rn = 0;
    for (let i = 0; i < n; i++) rn += r[i] * r[i];
    if (Math.sqrt(rn) / bnorm < tol) break;
    matvec(input, c, p, Ap);
    let pAp = 0;
    for (let i = 0; i < n; i++) pAp += p[i] * Ap[i];
    if (!(pAp > 0)) break;
    const alpha = rz / pAp;
    for (let i = 0; i < n; i++) {
      x[i] += alpha * p[i];
      r[i] -= alpha * Ap[i];
      z[i] = pre[i] * r[i];
    }
    let rzNew = 0;
    for (let i = 0; i < n; i++) rzNew += r[i] * z[i];
    const beta = rzNew / rz;
    rz = rzNew;
    for (let i = 0; i < n; i++) p[i] = z[i] + beta * p[i];
  }
  return x;
}

/** Deterministic 32-bit PRNG. */
export function rng(seed: number): () => number {
  let a = seed >>> 0 || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function normal(rand: () => number): () => number {
  let spare: number | null = null;
  return () => {
    if (spare != null) {
      const s = spare;
      spare = null;
      return s;
    }
    let u = 0, v = 0;
    while (u === 0) u = rand();
    v = rand();
    const m = Math.sqrt(-2 * Math.log(u));
    spare = m * Math.sin(2 * Math.PI * v);
    return m * Math.cos(2 * Math.PI * v);
  };
}

export function hashSeed(...parts: (string | number)[]): number {
  let h = 2166136261;
  for (const p of parts) {
    const s = String(p);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    h ^= 0x5f;
  }
  return h >>> 0;
}

/** Maximum a posteriori latent strengths. */
export function mapEstimate(input: FitInput, warmStart?: Float64Array): { theta: Float64Array; curv: Curv; iterations: number; converged: boolean } {
  const n = input.n;
  let theta = new Float64Array(n);
  if (warmStart && warmStart.length === n && warmStart.every(Number.isFinite)) theta.set(warmStart);
  else theta.set(input.priorMean);
  let cur = evaluate(input, theta, true);
  let iterations = 0;
  let converged = n === 0;
  for (; iterations < MAX_OUTER && !converged; iterations++) {
    const step = pcg(input, cur.curv!, cur.grad, undefined, 1e-9);
    let slope = 0;
    for (let i = 0; i < n; i++) slope += cur.grad[i] * step[i];
    let alpha = 1;
    let next = theta;
    let nextEval = cur;
    for (let ls = 0; ls < 30; ls++) {
      next = new Float64Array(n);
      for (let i = 0; i < n; i++) next[i] = theta[i] + alpha * step[i];
      nextEval = evaluate(input, next, false);
      if (nextEval.f >= cur.f + 1e-4 * alpha * slope) break;
      alpha /= 2;
    }
    let maxStep = 0;
    for (let i = 0; i < n; i++) maxStep = Math.max(maxStep, Math.abs(next[i] - theta[i]));
    theta = next;
    cur = evaluate(input, theta, true);
    if (maxStep < TOL) converged = true;
  }
  for (let i = 0; i < n; i++) if (!Number.isFinite(theta[i])) throw new FitError("Solver produced a non-finite estimate");
  return { theta, curv: cur.curv!, iterations, converged };
}

/**
 * Laplace draws: z = Σ_e √w_e (e_i − e_j) ε_e + √diag ∘ η has covariance H, so x = H⁻¹ z ~ N(0, H⁻¹).
 */
export function laplaceDraws(input: FitInput, theta: Float64Array, curv: Curv, nDraws: number, seed: number): { draws: Float64Array; sd: Float64Array } {
  const n = input.n;
  const draws = new Float64Array(nDraws * n);
  const gauss = normal(rng(seed));
  const z = new Float64Array(n);
  const sum2 = new Float64Array(n);
  for (let s = 0; s < nDraws; s++) {
    for (let i = 0; i < n; i++) z[i] = Math.sqrt(Math.max(curv.diag[i], 0)) * gauss();
    for (let e = 0; e < input.pairs.length; e++) {
      const t = Math.sqrt(curv.w[e]) * gauss();
      z[input.pairs[e].i] += t;
      z[input.pairs[e].j] -= t;
    }
    const x = pcg(input, curv, z, undefined, 1e-6, 200);
    const off = s * n;
    for (let i = 0; i < n; i++) {
      draws[off + i] = theta[i] + x[i];
      sum2[i] += x[i] * x[i];
    }
  }
  const sd = new Float64Array(n);
  for (let i = 0; i < n; i++) sd[i] = nDraws ? Math.sqrt(sum2[i] / nDraws) : 0;
  return { draws, sd };
}

export function fitPosterior(input: FitInput, opts: { draws: number; seed: number; warmStart?: Float64Array }): Fit {
  let m;
  try {
    m = mapEstimate(input, opts.warmStart);
  } catch (e) {
    if (!opts.warmStart) throw e;
    m = mapEstimate(input); // retry from a cold start
  }
  const { draws, sd } = laplaceDraws(input, m.theta, m.curv, opts.draws, opts.seed);
  for (let i = 0; i < draws.length; i++) if (!Number.isFinite(draws[i])) throw new FitError("Posterior draws are not finite");
  return { n: input.n, mean: m.theta, sd, draws, nDraws: opts.draws, iterations: m.iterations, converged: m.converged };
}

/** Per-item rank statistics among `subset` (indices), 1-based ranks. */
export function rankStats(fit: Fit, subset: number[], topN: number): { rank: Int32Array; lo: Int32Array; hi: Int32Array; pTop: Float64Array } {
  const m = subset.length;
  const order = subset.slice().sort((x, y) => fit.mean[y] - fit.mean[x] || x - y);
  const rank = new Int32Array(fit.n);
  order.forEach((idx, r) => (rank[idx] = r + 1));
  const lo = new Int32Array(fit.n);
  const hi = new Int32Array(fit.n);
  const pTop = new Float64Array(fit.n);
  if (!m) return { rank, lo, hi, pTop };
  const S = fit.nDraws;
  if (!S) {
    for (const idx of subset) {
      lo[idx] = hi[idx] = rank[idx];
      pTop[idx] = rank[idx] <= topN ? 1 : 0;
    }
    return { rank, lo, hi, pTop };
  }
  const ranks = new Int32Array(S * m);
  const tmp = subset.map((idx, k) => ({ idx, k, v: 0 }));
  for (let s = 0; s < S; s++) {
    const off = s * fit.n;
    for (const t of tmp) t.v = fit.draws[off + t.idx];
    tmp.sort((a, b) => b.v - a.v || a.idx - b.idx);
    tmp.forEach((t, r) => {
      ranks[t.k * S + s] = r + 1;
      if (r < topN) pTop[t.idx] += 1;
    });
  }
  const col = new Int32Array(S);
  subset.forEach((idx, k) => {
    for (let s = 0; s < S; s++) col[s] = ranks[k * S + s];
    col.sort();
    lo[idx] = col[Math.floor(0.05 * (S - 1))];
    hi[idx] = col[Math.ceil(0.95 * (S - 1))];
    pTop[idx] /= S;
  });
  return { rank, lo, hi, pTop };
}
