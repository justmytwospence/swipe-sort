// One entry per wine and vintage from a cellar export or tasting log. Bottles and repeat tastings
// collapse; a wine drunk down to zero stays.

import { clean, clip, groupRows, matchKey, mentions, pick, sortEntries, withSuffix, type Rollup } from "./rollup";

/** A year, non-vintage, or unknown. They never merge with each other. */
export type Vintage = number | "NV" | null;

export type WineRow = {
  line: number;
  wineId?: string;
  producer?: string;
  /** The cuvée, or the whole wine name. */
  name?: string;
  appellation?: string;
  vintage: Vintage;
  region?: string;
  grape?: string;
  style?: string;
  tasted: boolean;
  /** YYYY-MM-DD */
  tastedOn?: string;
  /** Bottles in the cellar. */
  quantity?: number;
};

export type WineFacets = {
  producer: string | null;
  region: string | null;
  grape: string | null;
  style: string | null;
  vintage: Vintage;
  tasted: boolean;
  inCellar: boolean;
  lastTasted: string | null;
};

function fullName(producer: string | null, name: string | null, vintage: Vintage): string {
  const base = [producer && !(name && mentions(name, producer)) && producer, name].filter(Boolean).join(" ");
  return vintage == null || mentions(clip(base), String(vintage)) ? clip(base) : withSuffix(base, ` ${vintage}`);
}

export function rollupWine(rows: WineRow[]): Rollup<WineFacets> {
  const { groups, warnings, counts } = groupRows("wine", rows, {
    id: (r) => (clean(r.wineId) ? JSON.stringify([clean(r.wineId), r.vintage]) : null),
    match: (r) => matchKey(r.producer, r.name, r.appellation, String(r.vintage ?? "")),
    label: (r) => fullName(clean(r.producer) || null, clean(r.name) || null, r.vintage),
    missing: (r) => (clean(r.producer) || clean(r.name) ? null : "Producer and wine name are both missing."),
  });
  const entries = groups.map(({ identity, rows }) => {
    const producer = pick(rows, (r) => r.producer);
    const { vintage } = rows[0];
    return {
      identity,
      name: fullName(producer, pick(rows, (r) => r.name), vintage),
      subtitle: clip(pick(rows, (r) => r.appellation) ?? "") || null,
      facets: {
        producer,
        region: pick(rows, (r) => r.region),
        grape: pick(rows, (r) => r.grape),
        style: pick(rows, (r) => r.style),
        vintage,
        tasted: rows.some((r) => r.tasted),
        inCellar: rows.some((r) => (r.quantity ?? 0) > 0),
        lastTasted: rows.find((r) => r.tastedOn)?.tastedOn ?? null,
      },
    };
  });
  return { entries: sortEntries(entries), warnings, counts };
}
