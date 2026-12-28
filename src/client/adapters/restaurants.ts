import { applyVenueMerges, mergeVenues, type AmbiguousReason, type VenueRow } from "@/domain/restaurants";
import type { ImportAdapter, PreviewRow } from "../importAdapters";
import { detectVenueColumns, venueRowsFromGeoJson, venueRowsFromSheet, type VenueColumns } from "../restaurant-import";

const WHY: Record<AmbiguousReason, string> = {
  "missing-address": "Same name, but an address is missing.",
  "similar-address": "Same name and almost the same address.",
  "same-address": "Same name and address, listed under different place IDs.",
};

export const restaurantsAdapter: ImportAdapter = {
  id: "restaurants",
  label: "Restaurants",
  hint: "Lists of saved or visited places, as spreadsheets or GeoJSON. Add several at once: a place in more than one becomes one item, and branches of a chain stay apart. Addresses, links and dates are used to match and never leave this device.",
  accept: ".csv,.tsv,.xlsx,.geojson,.json,text/csv,text/tab-separated-values,application/geo+json,application/json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  multiple: true,
  fields: [
    { key: "name", label: "Name", required: true },
    { key: "address", label: "Address" },
    { key: "city", label: "City" },
    { key: "neighborhood", label: "Neighborhood" },
    { key: "cuisine", label: "Cuisine" },
    { key: "place", label: "Place ID or map link" },
    { key: "visited", label: "Visited" },
    { key: "visitDate", label: "Visit date" },
    { key: "list", label: "List" },
  ],
  detect: (headers) => detectVenueColumns(headers),
  async readDocument(file) {
    return /\.(geo)?json$/i.test(file.name) ? venueRowsFromGeoJson(await file.text()) : null;
  },
  parse(docs, selection) {
    const rows = docs.flatMap((d) => {
      const from = d.sheet ? venueRowsFromSheet(d.sheet, d.header, { rating: null, ...d.mapping } as VenueColumns) : (d.data as VenueRow[]);
      return from.map((r) => (r.list ? r : { ...r, list: d.name }));
    });
    const found = mergeVenues(rows);
    const pairs = new Map(found.ambiguous.map((a) => [JSON.stringify(a.pair), a]));
    const merged = applyVenueMerges(found, selection.merges.flatMap((id) => (pairs.has(id) ? [pairs.get(id)!.pair] : [])));
    const byId = new Map(found.entries.map((e) => [e.identity, e]));
    const alike = new Set(merged.needsLabel.flat());
    const say = (id: string) => [byId.get(id)?.name, byId.get(id)?.subtitle].filter(Boolean).join(", ");
    return {
      rows: merged.entries.map((e): PreviewRow => ({ identity: e.identity, name: e.name, subtitle: e.subtitle, facets: e.facets, ...(alike.has(e.identity) ? { flag: "Another place looks the same. Change the subtitle to tell them apart." } : {}) })),
      choices: [],
      filters: [
        { facet: "city", label: "City", kind: "choice" },
        { facet: "visited", label: "Visited", kind: "choice", labels: { yes: "Visited", no: "Not visited", unknown: "Not known" } },
        { facet: "cuisine", label: "Cuisine", kind: "choice" },
        { facet: "lists", label: "List", kind: "choice" },
      ],
      suggestions: [...pairs].map(([id, a]) => ({ id, label: [...new Set(a.pair.map(say))].join(" and "), detail: WHY[a.reason] })),
      summary: `${found.counts.rows.toLocaleString()} rows, ${merged.entries.length.toLocaleString()} places`,
      notes: found.warnings,
      errors: [],
      questions: ["Where would you rather eat?", "Which would you go back to first?"],
      name: "Restaurants",
    };
  },
};
