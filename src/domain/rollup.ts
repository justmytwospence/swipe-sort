// Rolls the rows of a tasting log up into one entry per thing. `identity` and `facets` stay in the
// browser; only `name` and `subtitle` are safe to publish, so build them from public fields alone.

import { IMPORT_MAX_TEXT } from "./import";

export type Entry<F> = { identity: string; name: string; subtitle: string | null; facets: F };

/** A row that was skipped, or rows left unmerged. Messages quote public fields only. */
export type RollupWarning = { line: number; message: string };

export type RollupCounts = { rows: number; entries: number; merged: number; skipped: number; ambiguous: number };

export type Rollup<F> = { entries: Entry<F>[]; counts: RollupCounts; warnings: RollupWarning[] };

export const clean = (s: string | undefined) => (s ?? "").normalize("NFC").replace(/\s+/g, " ").trim();

/** Case, whitespace and Unicode form only, so barrels, years and named releases stay distinct. */
export const matchKey = (...parts: (string | undefined)[]) => JSON.stringify(parts.map((p) => clean(p).toLowerCase()));

export const clip = (s: string, max = IMPORT_MAX_TEXT) => s.slice(0, max).replace(/[\uD800-\uDBFF]$/, "").trim();

/** Cut the base, not the suffix: the suffix is what tells two cards apart. */
export const withSuffix = (base: string, suffix: string) => clip(clip(base, Math.max(0, IMPORT_MAX_TEXT - suffix.length)) + suffix);

/** Whether `part` already appears in `text` as whole words. */
export function mentions(text: string, part: string): boolean {
  const escaped = clean(part).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "iu").test(clean(text));
}

/** The first non-empty value; group rows come newest tasting first. */
export function pick<R>(rows: R[], get: (row: R) => string | undefined): string | null {
  for (const r of rows) {
    const v = clean(get(r));
    if (v) return v;
  }
  return null;
}

/**
 * Group by source id, else by match key. A row without an id joins an id group only when exactly one
 * has its key.
 */
export function groupRows<R extends { line: number; tastedOn?: string }>(
  kind: string,
  rows: R[],
  by: { id: (row: R) => string | null; match: (row: R) => string; label: (row: R) => string; missing: (row: R) => string | null },
) {
  const groups = new Map<string, R[]>();
  const ids = new Map<string, Set<string>>();
  const loose: R[] = [];
  const warnings: RollupWarning[] = [];
  const add = (identity: string, row: R) => {
    const g = groups.get(identity);
    if (g) g.push(row);
    else groups.set(identity, [row]);
  };
  let skipped = 0;
  for (const row of rows) {
    const missing = by.missing(row);
    if (missing) {
      warnings.push({ line: row.line, message: missing });
      skipped++;
      continue;
    }
    const id = by.id(row);
    if (!id) {
      loose.push(row);
      continue;
    }
    const identity = `${kind}:id:${id}`;
    add(identity, row);
    const match = by.match(row);
    ids.set(match, (ids.get(match) ?? new Set()).add(identity));
  }
  const unsure = new Map<string, { row: R; ids: number; rows: number }>();
  for (const row of loose) {
    const match = by.match(row);
    const found = [...(ids.get(match) ?? [])];
    if (found.length === 1) {
      add(found[0], row);
      continue;
    }
    add(`${kind}:name:${match}`, row);
    if (found.length < 2) continue;
    const u = unsure.get(match);
    if (u) u.rows++;
    else unsure.set(match, { row, ids: found.length, rows: 1 });
  }
  let ambiguous = 0;
  for (const u of unsure.values()) {
    ambiguous += u.rows;
    warnings.push({ line: u.row.line, message: `${clip(by.label(u.row))} has no id and matches ${u.ids} different ids; ${u.rows === 1 ? "1 row was" : `${u.rows} rows were`} kept separate.` });
  }
  for (const g of groups.values()) g.sort((a, b) => (b.tastedOn ?? "").localeCompare(a.tastedOn ?? "") || a.line - b.line);
  return {
    groups: [...groups].map(([identity, rows]) => ({ identity, rows })),
    warnings: warnings.sort((a, b) => a.line - b.line),
    counts: { rows: rows.length, entries: groups.size, merged: rows.length - skipped - groups.size, skipped, ambiguous },
  };
}

export const sortEntries = <F>(entries: Entry<F>[]) =>
  entries.sort((a, b) => a.name.localeCompare(b.name, "en") || (a.subtitle ?? "").localeCompare(b.subtitle ?? "", "en") || a.identity.localeCompare(b.identity, "en"));
