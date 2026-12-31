"use client";
// Readers for files that are about something in particular. Each turns files into rows to rank, with
// facts to filter by; all of it happens in the browser, and only what `requestRow` picks is sent.

import { importImageUrl, type ImportRow } from "@/domain/import";
import { tidyDetails, type ItemDetails } from "@/domain/itemDetails";
import { columnLabels, fileStem, looksLikeHeader, readImportFile, type Sheet } from "./import";
import { listAdapter } from "./adapters/list";
import { restaurantsAdapter } from "./adapters/restaurants";
import { feedsAdapter, podcastsAdapter } from "./adapters/feeds";
import { beerAdapter, wineAdapter } from "./adapters/tasting";
import { teamsAdapter } from "./adapters/teams";
import { trailsAdapter } from "./adapters/trails";
import { musicAdapter } from "./adapters/music";

export type Facet = string | number | boolean | null | readonly string[];

export type PreviewRow = {
  /** What makes it the same thing in the next version of the file; null when nothing does. Never sent. */
  identity: string | null;
  name: string;
  subtitle: string | null;
  imageUrl?: string;
  /** Kept with the item for you alone: a link to the original, a route's outline. Sent, never published. */
  details?: ItemDetails;
  facets: Record<string, Facet>;
  /** Something to look at before importing, e.g. that two items look the same. */
  flag?: string;
};

/** `choice` lists the values found; `number` and `date` (ISO days) are ranges. */
export type FilterDef = { facet: string; label: string; kind: "choice" | "number" | "date"; labels?: Record<string, string> };
export type ChoiceDef = { key: string; label: string; options: { value: string; label: string }[]; value: string };
/** Rows that may be the same thing, for you to join. `id` stays the same between reads. */
export type Suggestion = { id: string; label: string; detail: string };
export type Range = { min?: string; max?: string };
/** A number you can correct on each row: `facets[key]` in `unit`, kept in `Selection.values` as that times `per`. */
export type EditableDef = { key: string; label: string; unit: string; per: number; digits: number };

/** What you chose about a file, kept on this device for its next version. */
export type Selection = {
  choices: Record<string, string>;
  filters: Record<string, string[] | Range>;
  /** Ids of the suggestions you accepted. */
  merges: string[];
  /** By identity: your own name or subtitle, and rows you left out. */
  edits: Record<string, { name?: string; subtitle?: string }>;
  left: string[];
  /** By identity: your corrections of the reader's `editable` numbers, null for unknown. Metric, so a change of units loses nothing. */
  values?: Record<string, Record<string, number | null>>;
  /** `AdapterPreview.sources` of the files imported so far. */
  sources?: string[];
};
export const emptySelection = (): Selection => ({ choices: {}, filters: {}, merges: [], edits: {}, left: [] });

/** One file, read: a sheet with its columns mapped, or whatever `readDocument` made of it. */
export type ImportDocument = { name: string; sheet: Sheet | null; header: boolean; mapping: Record<string, number | null>; data?: unknown; /** The address it was read from: reading that again replaces it. */ source?: string };

export type AdapterPreview = {
  rows: PreviewRow[];
  choices: ChoiceDef[];
  filters: FilterDef[];
  suggestions: Suggestion[];
  /** Numbers to correct on each row; the reader applies `Selection.values` itself, before the filters. */
  editable?: EditableDef[];
  /** "120 rows, 43 beers". */
  summary: string;
  notes: string[];
  /** Problems that stop the import. */
  errors: string[];
  questions: string[];
  name?: string;
  historical?: boolean;
  /** For files that list only the latest: what each comes from (a feed's address), to know the next one by. */
  sources?: string[];
};

export type ImportAdapter = {
  id: string;
  /** What the file holds: "Sports teams". */
  label: string;
  hint: string;
  accept: string;
  multiple: boolean;
  /** Columns of a sheet, in the order to show them. */
  fields: { key: string; label: string; required?: boolean }[];
  detect(headers: string[]): Record<string, number | null>;
  /** Reads a file that isn't a sheet; null leaves it to the sheet reader. */
  readDocument?(file: File): Promise<unknown>;
  readSheet?(file: File): Promise<Sheet>;
  /** Ready-made lists to start from instead of a file. */
  builtins?: { id: string; label: string; data: unknown }[];
  /** The file may list only the latest: an update keeps items that aren't in it, unless you say otherwise. */
  keepsMissing?: boolean;
  /** Things the files point to that SwipeSort's server can read, one at a time and only when asked. */
  remote?: {
    label: string;
    /** `items` is how many it had, once read. */
    list(docs: ImportDocument[]): { url: string; label: string; items?: number }[];
    read(url: string): Promise<ImportDocument & { source: string }>;
    /** What became of everything the files point to; null when they are no list. */
    summary(docs: ImportDocument[], failed: number): string | null;
  };
  parse(docs: ImportDocument[], selection: Selection): AdapterPreview;
};

export const SHEET_ACCEPT = ".csv,.tsv,.xlsx,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** The specialised readers New pile offers, after the plain list. */
export const ADAPTERS: readonly ImportAdapter[] = [teamsAdapter, restaurantsAdapter, beerAdapter, wineAdapter, trailsAdapter, feedsAdapter, podcastsAdapter, musicAdapter];
export const adapterOf = (id: string | null | undefined): ImportAdapter => ADAPTERS.find((a) => a.id === id) ?? listAdapter;

export async function readDocument(adapter: ImportAdapter, file: File): Promise<ImportDocument> {
  const data = await adapter.readDocument?.(file);
  if (data != null) return { name: fileStem(file.name), sheet: null, header: false, mapping: {}, data };
  const sheet = await (adapter.readSheet ?? readImportFile)(file);
  const known = adapter.detect(sheet.rows[0] ?? []);
  const header = looksLikeHeader(sheet.rows[0] ?? []) || adapter.fields.some((f) => known[f.key] != null);
  return { name: fileStem(file.name), sheet, header, mapping: mappingFor(adapter, sheet, header) };
}

export function mappingFor(adapter: ImportAdapter, sheet: Sheet, header: boolean): Record<string, number | null> {
  const found = header ? adapter.detect((sheet.rows[0] ?? []).slice(0, sheet.width)) : {};
  return Object.fromEntries(adapter.fields.map((f) => [f.key, found[f.key] ?? null]));
}

export const documentColumns = (d: ImportDocument) => (d.sheet ? columnLabels(d.sheet, d.header) : []);

/** Whether every column a sheet can't do without is mapped. */
export const isMapped = (adapter: ImportAdapter, d: ImportDocument) => !d.sheet || adapter.fields.every((f) => !f.required || d.mapping[f.key] != null);

/** What a row sends: these fields and nothing else about it. */
export function requestRow(r: PreviewRow, key?: string): ImportRow {
  const image = r.imageUrl ? importImageUrl(r.imageUrl) : null;
  const details = tidyDetails(r.details);
  return { name: r.name, ...(r.subtitle ? { subtitle: r.subtitle } : {}), ...(image ? { imageUrl: image } : {}), ...(details ? { details } : {}), ...(key ? { key } : {}) };
}

/** What you typed for a number: null for nothing, undefined when it isn't one. */
export function readAmount(text: string): number | null | undefined {
  const t = text.trim();
  if (!t) return null;
  const n = Number(/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(t) ? t.replaceAll(",", "") : t);
  return /^[\d,]*\.?\d*$/.test(t) && Number.isFinite(n) ? n : undefined;
}

/** A GPS identity from before they were digests: the route itself. */
const RAW_ROUTE = /gps:(planned|recorded|unknown):/;
const withoutRoutes = (s: Selection): Selection => {
  const edits = Object.fromEntries(Object.entries(s.edits).filter(([id]) => !RAW_ROUTE.test(id)));
  return { ...s, merges: s.merges.filter((id) => !RAW_ROUTE.test(id)), left: s.left.filter((id) => !RAW_ROUTE.test(id)), edits };
};

/** The selection to keep once `preview` has been imported. */
export function keptSelection(selection: Selection, preview: AdapterPreview | null): Selection {
  const s = withoutRoutes(selection);
  return preview?.sources?.length ? { ...s, sources: [...new Set([...(s.sources ?? []), ...preview.sources])] } : s;
}

const NONE = "";
const valuesOf = (v: Facet): string[] => (v == null ? [NONE] : Array.isArray(v) ? (v.length ? [...v] : [NONE]) : [String(v)]);

/** The values a `choice` filter offers, most common first, with "" for rows that don't say. */
export function filterValues(rows: PreviewRow[], facet: string): { value: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const r of rows) for (const v of new Set(valuesOf(r.facets[facet] ?? null))) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => Number(a.value === NONE) - Number(b.value === NONE) || b.count - a.count || a.value.localeCompare(b.value));
}

function passes(row: PreviewRow, def: FilterDef, want: string[] | Range | undefined): boolean {
  if (!want) return true;
  const v = row.facets[def.facet] ?? null;
  if (Array.isArray(want)) return !want.length || valuesOf(v).some((x) => want.includes(x));
  const { min, max } = want as Range;
  if (!min && !max) return true;
  // A row that doesn't say can't be known to be in range.
  if (v == null || Array.isArray(v)) return false;
  if (def.kind === "date") return (!min || String(v) >= min) && (!max || String(v) <= max);
  return (!min || Number(v) >= Number(min)) && (!max || Number(v) <= Number(max));
}

/** The rows that match the filters, with your edits; `left` ones are still here, marked. */
export function selectRows(preview: Pick<AdapterPreview, "rows" | "filters">, s: Selection): { row: PreviewRow; left: boolean }[] {
  const left = new Set(s.left);
  return preview.rows
    .filter((r) => preview.filters.every((f) => passes(r, f, s.filters[f.facet])))
    .map((r) => {
      const e = r.identity == null ? undefined : s.edits[r.identity];
      const row = e ? { ...r, name: e.name?.trim() || r.name, subtitle: e.subtitle == null ? r.subtitle : e.subtitle.trim() || null } : r;
      return { row, left: r.identity != null && left.has(r.identity) };
    });
}
