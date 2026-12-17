import type { EntityKey } from "@/domain/types";

export type ReviewScope = "differences" | "all";
export type Review = { keys: EntityKey[]; index: number };

export function reviewKeys(ordered: EntityKey[], differences: EntityKey[], picked: EntityKey[], scope: ReviewScope): EntityKey[] {
  const filter = new Set(picked.length ? picked : scope === "differences" ? differences : ordered);
  return ordered.filter((key) => filter.has(key));
}

export function moveReview(review: Review, step: -1 | 1, decided: boolean): Review {
  const max = decided ? review.keys.length : Math.max(0, review.keys.length - 1);
  return { ...review, index: Math.max(0, Math.min(max, review.index + step)) };
}

export function pruneReview(review: Review, available: Set<EntityKey>): Review {
  const keys = review.keys.filter((key) => available.has(key));
  if (review.index >= review.keys.length) return { keys, index: keys.length };
  const successor = review.keys.slice(review.index).find((key) => available.has(key));
  return { keys, index: successor ? keys.indexOf(successor) : keys.length };
}
