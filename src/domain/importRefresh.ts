// What a newer version of an imported file changes: rows are matched by their stable key only, never
// by position or by name. Pure, so the preview and the update that follows it agree.

import { importImageUrl, type KeyedImportRow } from "./import";
import { sameDetails, type ItemDetails } from "./itemDetails";

export type StoredRow = { id: number; /** Null for rows imported without keys. */ key: string | null; name: string; subtitle: string | null; image: string | null; details?: ItemDetails | null; removed: boolean };
export type RowLabel = { name: string; subtitle: string | null };

export type RefreshPlan = {
  added: KeyedImportRow[];
  /** Rows that are still there, or back: their local id, new values and key. */
  kept: { id: number; row: KeyedImportRow; from: RowLabel; changed: boolean; returning: boolean }[];
  removed: { id: number; from: RowLabel }[];
};
export type PlanProblem = "unknown_row" | "duplicate_key" | "nothing_matches";

export const rowLabel = (r: { name: string; subtitle?: string | null }): RowLabel => ({ name: r.name.trim(), subtitle: r.subtitle?.trim() || null });

/**
 * `links` gives keys to stored rows you matched by hand (rows without one, or whose secret was lost).
 * `keepMissing` is for files that only list the latest: a row that isn't in it stays. Then nothing can be
 * lost, so a file known to be from the same source may have nothing in common any more.
 */
export function planRefresh(stored: StoredRow[], rows: KeyedImportRow[], links: { id: number; key: string }[] = [], keepMissing = false, sameSource = false): RefreshPlan | PlanProblem {
  const byId = new Map(stored.map((s) => [s.id, s]));
  const linked = new Map<number, string>();
  for (const l of links) {
    if (!byId.has(l.id)) return "unknown_row";
    if (linked.has(l.id)) return "duplicate_key";
    linked.set(l.id, l.key);
  }
  const byKey = new Map<string, StoredRow>();
  for (const s of stored) {
    // Links replace every old key: a file matched by hand has a new secret, so the old keys mean nothing.
    const key = links.length ? linked.get(s.id) : s.key;
    if (key == null) continue;
    if (byKey.has(key)) return "duplicate_key";
    byKey.set(key, s);
  }
  const plan: RefreshPlan = { added: [], kept: [], removed: [] };
  const seen = new Set<number>();
  for (const row of rows) {
    const s = byKey.get(row.key);
    if (!s) {
      plan.added.push(row);
      continue;
    }
    seen.add(s.id);
    const [from, to] = [rowLabel(s), rowLabel(row)];
    plan.kept.push({ id: s.id, row, from, changed: from.name !== to.name || from.subtitle !== to.subtitle || s.image !== (row.imageUrl?.trim() ? importImageUrl(row.imageUrl) : null) || !sameDetails(s.details, row.details), returning: s.removed });
  }
  // A file with nothing in common is the wrong file, or lost keys: never a reason to empty the pile.
  if (!plan.kept.some((k) => !k.returning) && !(keepMissing && sameSource)) return "nothing_matches";
  if (keepMissing) return plan;
  for (const s of stored) if (!s.removed && !seen.has(s.id)) plan.removed.push({ id: s.id, from: rowLabel(s) });
  return plan;
}

/** Counts and labels to show before anything changes. */
export type RefreshPreview = {
  /** Sent back with the update: it is refused if the pile or the file changed since. */
  digest: string;
  revision: number;
  added: RowLabel[];
  renamed: { from: RowLabel; to: RowLabel }[];
  removed: RowLabel[];
  returning: RowLabel[];
  unchanged: number;
  /** Of those unchanged, how many get another image, link or outline. */
  detailed: number;
  /** Other piles made from the same import: each keeps its own copy as it is. */
  otherPiles: number;
};

export function describePlan(plan: RefreshPlan): Omit<RefreshPreview, "digest" | "revision" | "otherPiles"> {
  const same = (a: RowLabel, b: RowLabel) => a.name === b.name && a.subtitle === b.subtitle;
  const renamed = plan.kept.filter((k) => !same(k.from, rowLabel(k.row))).map((k) => ({ from: k.from, to: rowLabel(k.row) }));
  return {
    added: plan.added.map(rowLabel),
    renamed,
    removed: plan.removed.map((r) => r.from),
    returning: plan.kept.filter((k) => k.returning).map((k) => rowLabel(k.row)),
    unchanged: plan.kept.filter((k) => !k.returning && same(k.from, rowLabel(k.row))).length,
    detailed: plan.kept.filter((k) => k.changed && !k.returning && same(k.from, rowLabel(k.row))).length,
  };
}
