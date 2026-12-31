import { buildHikes, buildTrails, detectTrailColumns, suggestGroups, trailsFromSheet, trailSubtitle, type TrailColumns, type TrailEntry, type TrailFacets, type TrailInput, type TrailSuggestion, type Units } from "@/domain/trails";
import { tidyDetails } from "@/domain/itemDetails";
import { readGpx, type Gpx } from "../gpx";
import type { ImportAdapter, ImportDocument, PreviewRow, Selection } from "../importAdapters";

const PER = { imperial: { distance: 1609.344, gain: 0.3048, far: "miles", up: "feet" }, metric: { distance: 1000, gain: 1, far: "km", up: "m" } } as const;

function facts(f: TrailFacets, lists: string[], units: Units): PreviewRow["facets"] {
  const per = PER[units];
  return { region: f.region, difficulty: f.difficulty, completed: f.completed, list: lists, date: f.date, distance: f.distanceM == null ? null : f.distanceM / per.distance, gain: f.gainM == null ? null : f.gainM / per.gain };
}

type Read = { inputs: TrailInput[]; notes: string[]; suggestions: TrailSuggestion[] };
/** Comparing shapes is slow with hundreds of tracks: once per set of files, not per choice. */
const cache = new WeakMap<ImportDocument[], Partial<Record<Units, Read>>>();

function readAll(docs: ImportDocument[], units: Units): Read {
  const known = cache.get(docs) ?? {};
  cache.set(docs, known);
  return (known[units] ??= (() => {
    const inputs: TrailInput[] = [];
    const notes: string[] = [];
    for (const d of docs) {
      const from = d.sheet ? trailsFromSheet(d.sheet, d.header, d.mapping as TrailColumns, units) : (d.data as Gpx);
      inputs.push(...from.entries);
      notes.push(...from.warnings);
    }
    const found = suggestGroups(inputs);
    return { inputs, notes: [...notes, ...found.warnings], suggestions: found.groups };
  })());
}

const membersOf = (id: string): string[] => JSON.parse(id) as string[];

/**
 * The groups you joined, as lists of members. A group keeps its first member for good, because that is
 * its identity: when a newer file makes a group bigger, the earlier one goes first.
 */
export function joined(merges: string[]): string[][] {
  const groups: string[][] = [];
  for (const id of merges) {
    const members = membersOf(id);
    const same = groups.find((g) => g.some((m) => members.includes(m)));
    if (same) same.push(...members.filter((m) => !same.includes(m)));
    else groups.push([...members]);
  }
  return groups;
}

function toRow(e: TrailEntry, kind: string, units: Units, values: Selection["values"]): PreviewRow {
  const identity = `${kind}:${e.identity}`;
  const { distance = e.facets.distanceM, gain = e.facets.gainM } = values?.[identity] ?? {};
  const details = tidyDetails({ originalUrl: e.url ?? undefined, outline: e.outline ?? undefined });
  return { identity, name: e.name, subtitle: trailSubtitle(distance, gain, units), ...(details ? { details } : {}), facets: facts({ ...e.facets, distanceM: distance, gainM: gain }, e.lists, units) };
}

export const trailsAdapter: ImportAdapter = {
  id: "trails",
  label: "Trails and hikes",
  hint: "GPX files, several at once, or a spreadsheet of trails. Rank each trail once, or each time you hiked. The pile keeps the shape of a route without its place, and a link if the file has one, both only for you. Coordinates, times and dates are read on this device and never sent; check that the names don't say where you live.",
  accept: ".gpx,.csv,.tsv,.xlsx,application/gpx+xml,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  multiple: true,
  fields: [
    { key: "name", label: "Name", required: true },
    { key: "region", label: "Region" },
    { key: "difficulty", label: "Difficulty" },
    { key: "distance", label: "Distance" },
    { key: "gain", label: "Elevation gain" },
    { key: "completed", label: "Completed" },
    { key: "date", label: "Date" },
    { key: "trailId", label: "Trail ID" },
    { key: "link", label: "Link" },
    { key: "list", label: "List" },
  ],
  detect: (headers) => detectTrailColumns(headers),
  async readDocument(file) {
    return /\.gpx$/i.test(file.name) ? readGpx(await file.text()) : null;
  },
  parse(docs, selection) {
    const units: Units = selection.choices.units === "metric" ? "metric" : "imperial";
    const hikes = selection.choices.kind === "hikes";
    const { inputs, notes, suggestions } = readAll(docs, units);
    const groups = joined(selection.merges);
    const built = (hikes ? buildHikes : buildTrails)(inputs, groups, units);
    const per = PER[units];
    return {
      rows: built.entries.map((e) => toRow(e, hikes ? "hike" : "trail", units, selection.values)),
      choices: [
        { key: "kind", label: "Rank", value: hikes ? "hikes" : "trails", options: [{ value: "trails", label: "Trails, once each" }, { value: "hikes", label: "Hikes, every outing" }] },
        { key: "units", label: "Units", value: units, options: [{ value: "imperial", label: "Miles and feet" }, { value: "metric", label: "Kilometers and meters" }] },
      ],
      filters: [
        { facet: "region", label: "Region", kind: "choice" },
        { facet: "difficulty", label: "Difficulty", kind: "choice" },
        ...(hikes ? [] : [{ facet: "completed", label: "Completed", kind: "choice" as const, labels: { true: "Completed", false: "Not completed" } }]),
        { facet: "list", label: "List", kind: "choice" },
        { facet: "distance", label: `Distance, ${per.far}`, kind: "number" },
        { facet: "gain", label: `Elevation gain, ${per.up}`, kind: "number" },
        { facet: "date", label: "Date", kind: "date" },
      ],
      editable: [
        { key: "distance", label: "Distance", unit: per.far, per: per.distance, digits: 2 },
        { key: "gain", label: "Gain", unit: per.up, per: per.gain, digits: 0 },
      ],
      suggestions: suggestions.map((s) => ({ id: JSON.stringify(s.members), label: s.name, detail: `${s.members.length} look like the same trail${s.reversed.length ? `, ${s.reversed.length} the other way round` : ""}.` })),
      summary: `${inputs.length.toLocaleString()} read, ${built.entries.length.toLocaleString()} ${hikes ? (built.entries.length === 1 ? "hike" : "hikes") : built.entries.length === 1 ? "trail" : "trails"}`,
      notes: [...notes, ...built.warnings],
      errors: [],
      questions: hikes ? ["Which outing did you enjoy more?"] : ["Which trail would you rather hike?"],
      name: hikes ? "Hikes" : "Trails",
    };
  },
};
