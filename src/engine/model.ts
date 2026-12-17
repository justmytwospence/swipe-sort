// Ordered-logistic paired-comparison model with soft tier and placement evidence.
// Pure, isomorphic code: used by the browser Worker and by the server.

export const ENGINE_VERSION = "olpc-1";

/** Half-width of the tie region on the latent difference scale. */
export const TIE_DELTA = 0.35;
/** F|D, D|C, C|B, B|A, A|S thresholds on the latent scale. */
export const TIER_THRESHOLDS = [-1.6, -0.8, 0, 0.8, 1.6] as const;
export const TIER_SCALE = 0.55;
export const PRIOR_SD = 1.5;
export const PLACEMENT_SD = 0.6;
export const PLACEMENT_CLIP = 3;
/** Tier letters indexed by category: 0 = F ... 5 = S. */
export const TIER_BY_INDEX = ["F", "D", "C", "B", "A", "S"] as const;
export type TierLetter = (typeof TIER_BY_INDEX)[number];
export const tierIndex = (t: TierLetter): number => TIER_BY_INDEX.indexOf(t);

export type PairCount = { i: number; j: number; wi: number; wj: number; ties: number };

/** Everything the solver needs, indexed 0..n-1. */
export type FitInput = {
  n: number;
  priorMean: Float64Array;
  priorSd: Float64Array;
  pairs: PairCount[];
  /** Declared tier category (0 = F .. 5 = S) or -1. */
  tiers: Int8Array;
  /** Soft placement target or NaN. */
  targets: Float64Array;
};

export const sigmoid = (x: number): number => (x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x)));
export const logSigmoid = (x: number): number => (x >= 0 ? -Math.log1p(Math.exp(-x)) : x - Math.log1p(Math.exp(x)));

/** Outcome probabilities for latent difference d = θ_left − θ_right. */
export function outcomeProbs(d: number): [number, number, number] {
  const pa = sigmoid(d - TIE_DELTA);
  const pb = sigmoid(-d - TIE_DELTA);
  return [pa, Math.max(0, 1 - pa - pb), pb];
}

export type Term = { f: number; g: number; h: number };

/**
 * Log-likelihood of aggregated outcomes for one pair as a function of d = θ_i − θ_j.
 * Returns value f, first derivative g and curvature h = −f'' (≥ 0: the model is log-concave).
 */
export function pairTerm(d: number, wi: number, wj: number, ties: number): Term {
  let f = 0, g = 0, h = 0;
  if (wi) {
    const s = sigmoid(d - TIE_DELTA);
    f += wi * logSigmoid(d - TIE_DELTA);
    g += wi * (1 - s);
    h += wi * s * (1 - s);
  }
  if (wj) {
    const s = sigmoid(d + TIE_DELTA);
    f += wj * logSigmoid(-d - TIE_DELTA);
    g -= wj * s;
    h += wj * s * (1 - s);
  }
  if (ties) {
    const t = tieTerm(d);
    f += ties * t.f;
    g += ties * t.g;
    h += ties * t.h;
  }
  return { f, g, h };
}

function tieTerm(d: number): Term {
  const sign = d < 0 ? -1 : 1;
  const x = Math.abs(d);
  const s1 = sigmoid(TIE_DELTA - x);
  const s2 = sigmoid(-TIE_DELTA - x);
  const P = Math.max(s1 - s2, 1e-300);
  const dP = -s1 * (1 - s1) + s2 * (1 - s2);
  const d2P = (1 - 2 * s1) * s1 * (1 - s1) - (1 - 2 * s2) * s2 * (1 - s2);
  const g = dP / P;
  const second = d2P / P - g * g;
  return { f: Math.log(P), g: sign * g, h: Math.max(0, -second) };
}

/** Ordinal-logistic term of a declared tier (category k) on θ. */
export function tierTerm(theta: number, k: number): Term {
  const c = TIER_THRESHOLDS;
  const s = TIER_SCALE;
  const lower = k > 0 ? c[k - 1] : -Infinity;
  const upper = k < 5 ? c[k] : Infinity;
  // P = σ((upper − θ)/s) − σ((lower − θ)/s)  ==  σ((θ − lower)/s) − σ((θ − upper)/s).
  const mid = Number.isFinite(lower) && Number.isFinite(upper) ? (lower + upper) / 2 : Number.isFinite(lower) ? lower : upper;
  let p: number, q: number, slope: number;
  if (theta >= mid) {
    p = (upper - theta) / s;
    q = (lower - theta) / s;
    slope = -1 / s;
  } else {
    p = (theta - lower) / s;
    q = (theta - upper) / s;
    slope = 1 / s;
  }
  const sp = Number.isFinite(p) ? sigmoid(p) : p > 0 ? 1 : 0;
  const sq = Number.isFinite(q) ? sigmoid(q) : q > 0 ? 1 : 0;
  const P = Math.max(sp - sq, 1e-300);
  const dP = slope * (sp * (1 - sp) - sq * (1 - sq));
  const d2P = slope * slope * (sp * (1 - sp) * (1 - 2 * sp) - sq * (1 - sq) * (1 - 2 * sq));
  const g = dP / P;
  return { f: Math.log(P), g, h: Math.max(0, -(d2P / P - g * g)) };
}

export function gaussTerm(theta: number, mean: number, sd: number): Term {
  const prec = 1 / (sd * sd);
  const r = theta - mean;
  return { f: -0.5 * r * r * prec, g: -r * prec, h: prec };
}

/** Prior mean from a personal star rating (0-5, halves). */
export const ratingPrior = (rating: number | null): number | null =>
  rating == null || rating <= 0 ? null : Math.max(-1, Math.min(1, (rating - 3.5) * 0.6));

/** Prior mean copied (weakly) from another shelf's centered score. */
export const copiedPrior = (centeredScore: number): number => Math.max(-1, Math.min(1, 0.5 * centeredScore));

/** Tier suggested by a latent value. */
export function tierFor(theta: number): TierLetter {
  let k = 0;
  while (k < 5 && theta > TIER_THRESHOLDS[k]) k++;
  return TIER_BY_INDEX[k];
}
