import type { EntityKey, Projection } from "./types";

/**
 * One tier's row (`keys`, in the order it shows them) as your comparisons rank it: by estimate, never
 * by a hand-made order, with items never compared last, as they were.
 */
export function tierByEstimate(keys: EntityKey[], projection: Pick<Projection, "estimates" | "unplaced">): EntityKey[] {
  const unplaced = new Set(projection.unplaced);
  const mean = (k: EntityKey) => projection.estimates[k]?.mean;
  const ranked = keys.filter((k) => !unplaced.has(k) && mean(k) != null);
  const known = new Set(ranked);
  return [...ranked.sort((a, b) => mean(b)! - mean(a)!), ...keys.filter((k) => !known.has(k))];
}
