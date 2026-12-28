import { describe, expect, it } from "vitest";
import { detectVenueColumns, venueRowsFromGeoJson, venueRowsFromSheet } from "@/client/restaurant-import";
import { ImportFileError, toSheet } from "@/client/import";
import { mergeVenues } from "@/domain/restaurants";

describe("reading restaurant files", () => {
  it("detects columns by header and leaves notes and saved dates unread", () => {
    const sheet = toSheet([
      ["Title", "Note", "URL", "Date", "Visit date", "Neighbourhood", "Category"],
      ["Noodle Bar", "private note", "https://maps.example.com/?cid=1234567", "2031-01-01", "", "Old Town", "Ramen"],
    ]);
    const mapping = detectVenueColumns(sheet.rows[0]);
    expect(mapping).toEqual({ name: 0, address: null, neighborhood: 5, city: null, cuisine: 6, place: 2, list: null, visited: null, visitDate: 4, rating: null });
    expect(venueRowsFromSheet(sheet, true, mapping)).toEqual([{ name: "Noodle Bar", place: "https://maps.example.com/?cid=1234567", neighborhood: "Old Town", cuisine: "Ramen" }]);
  });

  it("reads GeoJSON properties and address, never coordinates", () => {
    const rows = venueRowsFromGeoJson(
      JSON.stringify({
        type: "FeatureCollection",
        features: [
          { type: "Feature", geometry: { type: "Point", coordinates: [1.2345, 6.789] }, properties: { name: "Noodle Bar", address: "12 Test St", visited: true } },
          { type: "Feature", geometry: null, properties: { comment: "private", location: { name: "Taco Stand", address: "4 Sample Ave" } } },
          { type: "Feature", properties: null },
        ],
      }),
    );
    expect(rows).toEqual([{ name: "Noodle Bar", address: "12 Test St", visited: "true" }, { name: "Taco Stand", address: "4 Sample Ave" }, { name: "" }]);
    expect(mergeVenues(rows).counts).toMatchObject({ entries: 2, skipped: 1 });
  });

  it("refuses other files without quoting them", () => {
    for (const text of ["private address", '{"type":"private address"}', '{"type":"FeatureCollection","features":[]}']) {
      expect(() => venueRowsFromGeoJson(text)).toThrow(ImportFileError);
      expect(() => venueRowsFromGeoJson(text)).not.toThrow(/private/);
    }
  });
});
