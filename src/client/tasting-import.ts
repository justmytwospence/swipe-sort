"use client";
// Tasting logs, browser side: detect columns by header and build the typed rows the rollups take.
// Nothing here leaves the browser.

import type { BeerRow } from "@/domain/beer";
import type { Vintage, WineRow } from "@/domain/wine";
import { readImportFile, type Sheet } from "./import";

/** Raw logs run past the import limits because they are rolled up before importing. */
export const TASTING_MAX_ROWS = 50_000;
export const TASTING_MAX_FILE_BYTES = 20 * 1024 * 1024;

export const readTastingFile = (file: Blob & { name: string }) => readImportFile(file, { maxRows: TASTING_MAX_ROWS, maxBytes: TASTING_MAX_FILE_BYTES });

/** Mapped column indexes. */
export type Columns<K extends string> = Record<K, number | null>;

const norm = (s: string) => s.normalize("NFD").toLowerCase().replace(/[^a-z0-9]/g, "");

// Whole header names only: a looser match could take a venue or a note for the name.
export function detectColumns<K extends string>(headers: string[], aliases: Record<K, string[]>): Columns<K> {
  const labels = headers.map(norm);
  const used = new Set<number>();
  const out = {} as Columns<K>;
  for (const field in aliases) {
    const i = aliases[field].map((a) => labels.findIndex((l, i) => l === a && !used.has(i))).find((i) => i >= 0);
    out[field] = i ?? null;
    if (i != null) used.add(i);
  }
  return out;
}

/** Each data row as a reader of its mapped cells; empty cells are undefined. */
export function records<K extends string>(sheet: Sheet, header: boolean, mapping: Columns<K>) {
  const skip = header ? 1 : 0;
  return sheet.rows.slice(skip).map((r, k) => ({
    line: sheet.lines[k + skip],
    at: (field: K) => (mapping[field] == null ? undefined : r[mapping[field]]?.trim() || undefined),
  }));
}

function isoDate(y: number, m: number, d: number): string | undefined {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date.toISOString().slice(0, 10) : undefined;
}

const NUMERIC_DATE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/;

/** Dates as YYYY-MM-DD. Numeric dates are month first unless some value in the column can't be. */
export function dateReader(values: (string | undefined)[]) {
  const dayFirst = values.some((v) => Number(NUMERIC_DATE.exec(v ?? "")?.[1]) > 12);
  return (v: string | undefined): string | undefined => {
    if (!v) return undefined;
    const iso = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})/.exec(v);
    if (iso) return isoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    const n = NUMERIC_DATE.exec(v);
    if (n) return isoDate(Number(n[3]), Number(n[dayFirst ? 2 : 1]), Number(n[dayFirst ? 1 : 2]));
    // Written months ("5 Mar 2024"); anything else is left undated.
    const t = /[a-z]{3}/i.test(v) && /\d{4}/.test(v) ? new Date(v) : null;
    return t && !Number.isNaN(t.getTime()) ? isoDate(t.getFullYear(), t.getMonth() + 1, t.getDate()) : undefined;
  };
}

function decimal(v: string | undefined, max: number): number | undefined {
  const s = v?.replace(/\s*%$/, "").replace(",", ".");
  const n = s && /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
  return n <= max ? n : undefined;
}

// ---------------------------------------------------------------------------
// Beer

const BEER = {
  beerId: ["beerid"],
  checkinId: ["checkinid", "tastingid"],
  brewery: ["brewery", "breweryname", "brewer"],
  name: ["beername", "beer", "name"],
  variant: ["variant", "beervariant", "barrel", "barreltreatment", "treatment", "edition"],
  style: ["style", "beerstyle", "beertype", "type"],
  abv: ["abv", "beerabv"],
  tasted: ["tasted", "tastedon", "tasteddate", "datetasted", "tastingdate", "checkindate", "createdat", "date"],
};
export type BeerColumns = Columns<keyof typeof BEER>;

export const detectBeerColumns = (headers: string[]): BeerColumns => detectColumns(headers, BEER);

export function beerRowsFromSheet(sheet: Sheet, header: boolean, mapping: BeerColumns): BeerRow[] {
  const data = records(sheet, header, mapping);
  const date = dateReader(data.map((r) => r.at("tasted")));
  return data.map(({ line, at }) => ({
    line,
    beerId: at("beerId"),
    checkinId: at("checkinId"),
    brewery: at("brewery"),
    name: at("name") ?? "",
    variant: at("variant"),
    style: at("style"),
    abv: decimal(at("abv"), 100),
    tastedOn: date(at("tasted")),
  }));
}

// ---------------------------------------------------------------------------
// Wine

const WINE = {
  wineId: ["wineid"],
  producer: ["producer", "producername", "winery", "wineryname", "domaine", "estate"],
  name: ["cuvee", "winename", "wine", "name"],
  appellation: ["appellation", "aoc", "ava", "denomination"],
  vintage: ["vintage", "year"],
  region: ["region", "wineregion"],
  grape: ["grape", "grapes", "grapevariety", "varietal", "variety"],
  style: ["style", "winestyle", "type", "winetype", "color", "colour"],
  quantity: ["quantity", "qty", "bottles", "onhand", "quantityonhand"],
  // No bare "date": in a cellar list it is often the purchase.
  tasted: ["tasted", "tasteddate", "datetasted", "tastingdate", "lasttasted", "consumed", "consumeddate", "dateconsumed"],
};
export type WineColumns = Columns<keyof typeof WINE>;

export const detectWineColumns = (headers: string[]): WineColumns => detectColumns(headers, WINE);

function vintage(v: string | undefined): Vintage {
  if (!v) return null;
  if (/^(n\.?v\.?|non[- ]?vintage)$/i.test(v)) return "NV";
  const year = /^\d{4}$/.test(v) ? Number(v) : 0;
  return year >= 1700 && year <= 2100 ? year : null;
}

/**
 * A list without a quantity column is a tasting log, so every row was tasted. With one it is a cellar
 * list, where only rows with something in the tasting column (other than a "no") were.
 */
export function wineRowsFromSheet(sheet: Sheet, header: boolean, mapping: WineColumns): WineRow[] {
  const data = records(sheet, header, mapping);
  const date = dateReader(data.map((r) => r.at("tasted")));
  return data.map(({ line, at }) => {
    const tasted = at("tasted");
    return {
      line,
      wineId: at("wineId"),
      producer: at("producer"),
      name: at("name"),
      appellation: at("appellation"),
      vintage: vintage(at("vintage")),
      region: at("region"),
      grape: at("grape"),
      style: at("style"),
      quantity: decimal(at("quantity")?.replace(/,(?=\d{3}\b)/g, ""), Number.MAX_SAFE_INTEGER),
      tasted: mapping.quantity == null || (tasted != null && !/^(no|n|false|0)$/i.test(tasted)),
      tastedOn: date(tasted),
    };
  });
}
