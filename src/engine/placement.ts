// Direct placement: an immediate, stable block move plus one bounded soft target per moved item.
// A move never becomes wins over the books it jumped.

import { PLACEMENT_CLIP } from "./model";

/**
 * Move `selected` as a block so its first element lands at 1-based `position` among the final order.
 * Selected keys keep their relative order (ranked ones first in ranking order, then newcomers in the
 * order given). Unknown keys are ignored. Position is clamped to the valid range.
 */
export function place(order: string[], selected: string[], position: number, eligible?: Set<string>): string[] {
  const sel = new Set(selected.filter((k) => !eligible || eligible.has(k)));
  if (!sel.size) return order.slice();
  const block = [...order.filter((k) => sel.has(k)), ...selected.filter((k) => sel.has(k) && !order.includes(k))];
  const uniqueBlock = [...new Set(block)];
  const rest = order.filter((k) => !sel.has(k));
  const at = Math.max(0, Math.min(Math.round(position) - 1, rest.length));
  return [...rest.slice(0, at), ...uniqueBlock, ...rest.slice(at)];
}

/** Acklam's rational approximation to the standard normal quantile. */
export function normalQuantile(p: number): number {
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549671010229708, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const q = Math.min(Math.max(p, 1e-9), 1 - 1e-9);
  if (q < 0.02425) {
    const r = Math.sqrt(-2 * Math.log(q));
    return (((((c[0] * r + c[1]) * r + c[2]) * r + c[3]) * r + c[4]) * r + c[5]) / ((((d[0] * r + d[1]) * r + d[2]) * r + d[3]) * r + 1);
  }
  if (q > 1 - 0.02425) return -normalQuantile(1 - q);
  const r = q - 0.5;
  const s = r * r;
  return ((((((a[0] * s + a[1]) * s + a[2]) * s + a[3]) * s + a[4]) * s + a[5]) * r) / (((((b[0] * s + b[1]) * s + b[2]) * s + b[3]) * s + b[4]) * s + 1);
}

const clip = (x: number) => Math.max(-PLACEMENT_CLIP, Math.min(PLACEMENT_CLIP, x));
export const PLACEMENT_STEP = 0.6;

/**
 * Soft latent targets for the moved block in `nextOrder`, from the pre-move means of its new neighbours.
 * Inside the ranking: evenly spaced between neighbours. Beyond an extreme: 0.6 apart past it.
 * With no informative scores (flat start): the destination's normal quantile.
 */
export function placementTargets(nextOrder: string[], moved: string[], means: Map<string, number>): Record<string, number> {
  const movedSet = new Set(moved);
  const idx = nextOrder.findIndex((k) => movedSet.has(k));
  if (idx < 0) return {};
  const block: string[] = [];
  for (let i = idx; i < nextOrder.length && movedSet.has(nextOrder[i]); i++) block.push(nextOrder[i]);
  const above = idx > 0 ? nextOrder[idx - 1] : null;
  const below = idx + block.length < nextOrder.length ? nextOrder[idx + block.length] : null;
  const ma = above != null ? means.get(above) : undefined;
  const mb = below != null ? means.get(below) : undefined;
  const values = [...means.values()];
  const spread = values.length ? Math.max(...values) - Math.min(...values) : 0;
  const out: Record<string, number> = {};
  const k = block.length;
  if (spread < 1e-3 || (ma === undefined && mb === undefined)) {
    const N = nextOrder.length;
    block.forEach((key, j) => (out[key] = clip(normalQuantile(1 - (idx + j + 0.5) / N))));
    return out;
  }
  block.forEach((key, j) => {
    let t: number;
    if (ma !== undefined && mb !== undefined) t = ma + ((mb - ma) * (j + 1)) / (k + 1);
    else if (mb !== undefined) t = mb + PLACEMENT_STEP * (k - j);
    else t = (ma as number) - PLACEMENT_STEP * (j + 1);
    out[key] = clip(t);
  });
  return out;
}
