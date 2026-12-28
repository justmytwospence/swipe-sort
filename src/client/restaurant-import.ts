"use client";
// Restaurant lists, browser side: pick venue columns out of a parsed sheet, or read a GeoJSON
// FeatureCollection, into the rows `mergeVenues` takes. Only the named fields are read: notes,
// comments, coordinates and every other column or property stay behind.

import { ImportFileError, type Sheet } from "./import";
import { IMPORT_MAX_FILE_BYTES, IMPORT_MAX_ROWS } from "@/domain/import";
import type { VenueRow } from "@/domain/restaurants";

export type VenueColumns = Record<keyof VenueRow, number | null>;

// In order of preference. No bare "date" or "status": in a saved list they say when it was saved.
const ALIASES: Record<keyof VenueRow, string[]> = {
  name: ["name", "title", "restaurant", "restaurantname", "venue", "venuename", "placename"],
  address: ["address", "fulladdress", "formattedaddress", "streetaddress"],
  neighborhood: ["neighborhood", "neighbourhood", "district", "area"],
  city: ["city", "town", "locality"],
  cuisine: ["cuisine", "cuisines", "foodtype", "category"],
  place: ["placeid", "googleplaceid", "mapslink", "mapsurl", "maplink", "mapurl", "googlemapslink", "googlemapsurl", "url", "link"],
  list: ["list", "listname", "collection"],
  visited: ["visited", "hasvisited", "beenthere", "been"],
  visitDate: ["visitdate", "datevisited", "visitedon", "lastvisit", "lastvisited", "diningdate"],
  rating: ["rating", "myrating", "score", "stars"],
};
const FIELDS = Object.keys(ALIASES) as (keyof VenueRow)[];

/** Columns by header name (the first of duplicates wins); null where none is recognized. */
export function detectVenueColumns(headers: string[]): VenueColumns {
  const labels = headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const find = (names: string[]) => names.map((n) => labels.indexOf(n)).find((i) => i >= 0) ?? null;
  return Object.fromEntries(FIELDS.map((f) => [f, find(ALIASES[f])])) as VenueColumns;
}

function venueRow(cell: (i: number) => string, mapping: VenueColumns): VenueRow {
  const row: VenueRow = { name: "" };
  for (const f of FIELDS) {
    const i = mapping[f];
    const value = i == null ? "" : cell(i).trim();
    if (value) row[f] = value;
  }
  return row;
}

/** One row per data line. Nameless rows are kept so `mergeVenues` can count them. */
export function venueRowsFromSheet(sheet: Sheet, header: boolean, mapping: VenueColumns): VenueRow[] {
  return sheet.rows.slice(header ? 1 : 0).map((r) => venueRow((i) => r[i] ?? "", mapping));
}

const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/**
 * One row per feature, from its properties (and a nested `location` object's). Geometry is never
 * read. Errors name the problem, not the file's contents.
 */
export function venueRowsFromGeoJson(text: string): VenueRow[] {
  if (text.length > IMPORT_MAX_FILE_BYTES) throw new ImportFileError("This file is too large. Keep only the places you want to rank, then try again.");
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\ufeff/, ""));
  } catch {
    throw new ImportFileError("This file isn't valid JSON.");
  }
  const { type, features } = record(data);
  if (type !== "FeatureCollection" || !Array.isArray(features)) throw new ImportFileError("This file isn't a GeoJSON FeatureCollection.");
  if (!features.length) throw new ImportFileError("This file has no places.");
  if (features.length > IMPORT_MAX_ROWS) throw new ImportFileError(`This file has more than ${IMPORT_MAX_ROWS.toLocaleString()} places.`);
  return features.map((feature) => {
    const properties = record(record(feature).properties);
    const values = [...Object.entries(properties), ...Object.entries(record(properties.location))].filter(([, v]) => ["string", "number", "boolean"].includes(typeof v));
    // The first of duplicate keys wins, so a property beats the nested location's.
    return venueRow((i) => String(values[i][1]), detectVenueColumns(values.map(([k]) => k)));
  });
}
