import { rollupBeer } from "@/domain/beer";
import { rollupWine } from "@/domain/wine";
import type { Rollup } from "@/domain/rollup";
import type { Facet, ImportAdapter, ImportDocument, PreviewRow } from "../importAdapters";
import { beerRowsFromSheet, detectBeerColumns, detectWineColumns, readTastingFile, wineRowsFromSheet, type BeerColumns, type WineColumns } from "../tasting-import";

const ACCEPT = ".csv,.tsv,.xlsx,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** Rows of every file, with lines that say which file they are from when there are several. */
const rowsOf = <R extends { line: number }>(docs: ImportDocument[], read: (d: ImportDocument) => R[]) => docs.flatMap((d) => (d.sheet ? read(d) : []));

function fromRollup<F extends object>(r: Rollup<F>, noun: [one: string, many: string]) {
  // Two source ids with one name are two items on purpose, but their cards would look the same.
  const cards = new Map<string, number>();
  const card = (e: { name: string; subtitle: string | null }) => JSON.stringify([e.name, e.subtitle]).toLowerCase();
  for (const e of r.entries) cards.set(card(e), (cards.get(card(e)) ?? 0) + 1);
  return {
    rows: r.entries.map((e): PreviewRow => ({ identity: e.identity, name: e.name, subtitle: e.subtitle, facets: e.facets as Record<string, Facet>, ...(cards.get(card(e))! > 1 ? { flag: "Another one looks the same. Change a name to tell them apart, or leave one out." } : {}) })),
    choices: [],
    suggestions: [],
    summary: `${r.counts.rows.toLocaleString()} rows, ${r.entries.length.toLocaleString()} ${r.entries.length === 1 ? noun[0] : noun[1]}`,
    notes: r.warnings.map((w) => `Row ${w.line}: ${w.message}`),
    errors: [],
  };
}

export const beerAdapter: ImportAdapter = {
  id: "beer",
  label: "Beer",
  hint: "A check-in export or tasting log. However often you had a beer, it becomes one item; barrel-aged and yearly versions stay apart. Venues, notes, ratings and photos are never read.",
  accept: ACCEPT,
  multiple: true,
  fields: [
    { key: "name", label: "Beer", required: true },
    { key: "brewery", label: "Brewery" },
    { key: "variant", label: "Variant" },
    { key: "style", label: "Style" },
    { key: "abv", label: "ABV" },
    { key: "tasted", label: "Date" },
    { key: "beerId", label: "Beer ID" },
    { key: "checkinId", label: "Check-in ID" },
  ],
  detect: (headers) => detectBeerColumns(headers),
  readSheet: readTastingFile,
  parse: (docs) => ({
    ...fromRollup(rollupBeer(rowsOf(docs, (d) => beerRowsFromSheet(d.sheet!, d.header, d.mapping as BeerColumns))), ["beer", "beers"]),
    filters: [
      { facet: "style", label: "Style", kind: "choice" },
      { facet: "brewery", label: "Brewery", kind: "choice" },
      { facet: "abv", label: "ABV %", kind: "number" },
      { facet: "checkins", label: "Times had", kind: "number" },
      { facet: "lastTasted", label: "Last had", kind: "date" },
    ],
    questions: ["Which beer would you rather have?"],
    name: "Beers",
  }),
};

const YES_NO = (yes: string, no: string) => ({ true: yes, false: no });

export const wineAdapter: ImportAdapter = {
  id: "wine",
  label: "Wine",
  hint: "A cellar list or tasting log. Each wine and vintage is one item, however many bottles or tastings; NV and unknown vintages stay apart. Scores, prices, notes and storage places are never read.",
  accept: ACCEPT,
  multiple: true,
  // Any one of producer or wine names it, so neither can be required alone.
  fields: [
    { key: "name", label: "Wine or cuvée" },
    { key: "producer", label: "Producer" },
    { key: "vintage", label: "Vintage" },
    { key: "appellation", label: "Appellation" },
    { key: "region", label: "Region" },
    { key: "grape", label: "Grape" },
    { key: "style", label: "Style" },
    { key: "tasted", label: "Tasted" },
    { key: "quantity", label: "Bottles left" },
    { key: "wineId", label: "Wine ID" },
  ],
  detect: (headers) => detectWineColumns(headers),
  readSheet: readTastingFile,
  parse(docs) {
    const unnamed = docs.some((d) => d.sheet && d.mapping.name == null && d.mapping.producer == null);
    return {
      ...fromRollup(rollupWine(rowsOf(docs, (d) => wineRowsFromSheet(d.sheet!, d.header, d.mapping as WineColumns))), ["wine", "wines"]),
      ...(unnamed ? { errors: ["Choose the column with the wine or its producer."] } : {}),
      filters: [
        { facet: "tasted", label: "Tasted", kind: "choice", labels: YES_NO("Tasted", "Not tasted") },
        { facet: "inCellar", label: "Cellar", kind: "choice", labels: YES_NO("In the cellar", "Not in the cellar") },
        { facet: "region", label: "Region", kind: "choice" },
        { facet: "grape", label: "Grape", kind: "choice" },
        { facet: "producer", label: "Producer", kind: "choice" },
        { facet: "vintage", label: "Vintage", kind: "choice" },
        { facet: "style", label: "Style", kind: "choice" },
        { facet: "lastTasted", label: "Last tasted", kind: "date" },
      ],
      questions: ["Which wine did you enjoy more?"],
      name: "Wines",
    };
  },
};
