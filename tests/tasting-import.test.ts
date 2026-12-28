import { describe, expect, it } from "vitest";
import { readImportFile, toSheet } from "@/client/import";
import { beerRowsFromSheet, detectBeerColumns, readTastingFile, TASTING_MAX_FILE_BYTES, TASTING_MAX_ROWS } from "@/client/tasting-import";
import { rollupBeer } from "@/domain/beer";

const csv = (lines: string[]) => new File([lines.join("\n")], "log.csv");

describe("readTastingFile", () => {
  it("reads past the importer's row limit, which stays as it was", async () => {
    const file = csv(["beer_name", ...Array.from({ length: 6000 }, (_, i) => `Beer ${i}`)]);
    await expect(readImportFile(file)).rejects.toThrow("more than 5,000 rows. A pile can hold");
    expect((await readTastingFile(file)).rows).toHaveLength(6001);
  });

  it("caps raw rows and bytes", async () => {
    const rows = Array.from({ length: TASTING_MAX_ROWS + 2 }, () => ["x"]);
    expect(() => toSheet(rows, TASTING_MAX_ROWS)).toThrow("more than 50,000 rows");
    const big = new File([new Uint8Array(TASTING_MAX_FILE_BYTES + 1)], "log.csv");
    await expect(readTastingFile(big)).rejects.toThrow("larger than 20 MB");
  });
});

describe("beer columns", () => {
  const sheet = toSheet([
    ["venue_name", "beer_name", "brewery_name", "beer_type", "beer_abv", "beer_id", "checkin_id", "created_at", "comment", "rating_score"],
    ["Secret Taproom", "Pale", "North Fen", "Pale Ale", "6,5%", "1", "a", "2024-03-02 18:00:00", "with Sam", "4.5"],
    ["Secret Taproom", "Pale", "North Fen", "Pale Ale", "n/a", "1", "b", "25/12/2023", "", ""],
  ]);

  it("detects whole headers and leaves private columns unmapped", () => {
    expect(detectBeerColumns(sheet.rows[0])).toEqual({ beerId: 5, checkinId: 6, brewery: 2, name: 1, variant: null, style: 3, abv: 4, tasted: 7 });
    expect(detectBeerColumns(["venue_name", "brewery_name"]).name).toBeNull();
  });

  it("builds typed rows and publishes nothing private", () => {
    const rows = beerRowsFromSheet(sheet, true, detectBeerColumns(sheet.rows[0]));
    expect(rows.map((r) => [r.line, r.abv, r.tastedOn])).toEqual([
      [2, 6.5, "2024-03-02"],
      [3, undefined, "2023-12-25"],
    ]);
    const [entry] = rollupBeer(rows).entries;
    expect([entry.name, entry.subtitle]).toEqual(["Pale", "North Fen · Pale Ale · 6.5% ABV"]);
  });

  it("reads numeric dates month first unless the column shows otherwise", () => {
    const dates = (values: string[]) => beerRowsFromSheet(toSheet(values.map((v) => [v])), false, { ...detectBeerColumns([]), tasted: 0 }).map((r) => r.tastedOn);
    expect(dates(["3/4/2024", "5 Mar 2024", "2024/1/9", "2/30/2024", "later"])).toEqual(["2024-03-04", "2024-03-05", "2024-01-09", undefined, undefined]);
    expect(dates(["3/4/2024", "13/4/2024"])).toEqual(["2024-04-03", "2024-04-13"]);
  });
});
