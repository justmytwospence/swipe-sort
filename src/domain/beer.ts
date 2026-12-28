// One entry per beer from a check-in export or tasting log.

import { clean, clip, groupRows, matchKey, mentions, pick, sortEntries, withSuffix, type Rollup, type RollupCounts } from "./rollup";

export type BeerRow = {
  line: number;
  beerId?: string;
  checkinId?: string;
  brewery?: string;
  name: string;
  variant?: string;
  style?: string;
  abv?: number;
  /** YYYY-MM-DD */
  tastedOn?: string;
};

export type BeerFacets = {
  brewery: string | null;
  style: string | null;
  abv: number | null;
  checkins: number;
  firstTasted: string | null;
  lastTasted: string | null;
};

export type BeerRollup = Rollup<BeerFacets> & { counts: RollupCounts & { duplicates: number } };

const fullName = (name: string, variant: string | null) => (variant && !mentions(clip(name), variant) ? withSuffix(name, ` (${variant})`) : clip(name));

export function rollupBeer(rows: BeerRow[]): BeerRollup {
  const { groups, warnings, counts } = groupRows("beer", rows, {
    id: (r) => clean(r.beerId) || null,
    match: (r) => matchKey(r.brewery, r.name, r.variant),
    label: (r) => [clean(r.brewery), fullName(clean(r.name), clean(r.variant))].filter(Boolean).join(" "),
    missing: (r) => (clean(r.name) ? null : "Beer name is missing."),
  });
  let duplicates = 0;
  const entries = groups.map(({ identity, rows }) => {
    const brewery = pick(rows, (r) => r.brewery);
    const style = pick(rows, (r) => r.style);
    const abv = rows.find((r) => r.abv != null)?.abv ?? null;
    // Overlapping exports repeat check-in ids; rows without one can't be told apart from a second pour.
    const ids = rows.map((r) => clean(r.checkinId)).filter(Boolean);
    const distinct = new Set(ids).size;
    duplicates += ids.length - distinct;
    const dates = rows.flatMap((r) => r.tastedOn ?? []).sort();
    const subtitle = [brewery, style, abv != null && `${Number(abv.toFixed(2))}% ABV`].filter(Boolean).join(" · ");
    return {
      identity,
      name: fullName(pick(rows, (r) => r.name)!, pick(rows, (r) => r.variant)),
      subtitle: clip(subtitle) || null,
      facets: { brewery, style, abv, checkins: rows.length - ids.length + distinct, firstTasted: dates[0] ?? null, lastTasted: dates.at(-1) ?? null },
    };
  });
  return { entries: sortEntries(entries), warnings, counts: { ...counts, duplicates } };
}
