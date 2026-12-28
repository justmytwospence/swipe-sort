import { describe, expect, it } from "vitest";
import { rollupWine, type WineRow } from "@/domain/wine";

const rows = (...list: (Partial<WineRow> & Pick<WineRow, "name">)[]): WineRow[] => list.map((r, i) => ({ line: i + 2, vintage: null, tasted: false, ...r }));

describe("rollupWine", () => {
  const vale = { producer: "Domaine Vale", name: "Les Pierres", appellation: "Chablis" };

  it("keeps vintages, NV and unknown apart", () => {
    const out = rollupWine(rows({ ...vale, vintage: 2015 }, { ...vale, vintage: 2016 }, { ...vale, vintage: "NV" }, { ...vale }, { ...vale, vintage: 2015 }));
    expect(out.entries.map((e) => [e.name, e.subtitle, e.facets.vintage])).toEqual([
      ["Domaine Vale Les Pierres", "Chablis", null],
      ["Domaine Vale Les Pierres 2015", "Chablis", 2015],
      ["Domaine Vale Les Pierres 2016", "Chablis", 2016],
      ["Domaine Vale Les Pierres NV", "Chablis", "NV"],
    ]);
    expect(out.counts).toEqual({ rows: 5, entries: 4, merged: 1, skipped: 0, ambiguous: 0 });
  });

  it("does not weigh bottles and keeps owned-only apart from tasted-only, down to zero bottles", () => {
    const out = rollupWine(
      rows(
        { wineId: "1", name: "Owned", quantity: 12, region: "Burgundy", grape: "Chardonnay", style: "White" },
        { wineId: "1", name: "Owned", quantity: 6 },
        { wineId: "2", name: "Drunk", quantity: 0, tasted: true, tastedOn: "2022-05-01" },
        { wineId: "2", name: "Drunk", quantity: 0, tasted: true, tastedOn: "2024-05-01" },
      ),
    );
    expect(out.entries.map((e) => [e.name, e.facets.tasted, e.facets.inCellar, e.facets.lastTasted])).toEqual([
      ["Drunk", true, false, "2024-05-01"],
      ["Owned", false, true, null],
    ]);
    expect(out.entries[1].facets).toMatchObject({ region: "Burgundy", grape: "Chardonnay", style: "White" });
  });

  it("matches by id and vintage, joining rows without an id only when one matches", () => {
    const out = rollupWine(
      rows(
        { ...vale, wineId: "5", vintage: 2015 },
        { ...vale, wineId: "5", vintage: 2016 },
        { ...vale, vintage: 2015, tasted: true },
        { ...vale, wineId: "6", vintage: 2016 },
        { ...vale, vintage: 2016 },
        { name: "" },
      ),
    );
    expect(out.entries.map((e) => [e.facets.vintage, e.facets.tasted])).toEqual([
      [2015, true],
      [2016, false],
      [2016, false],
      [2016, false],
    ]);
    expect(out.entries[0].identity).toBe('wine:id:["5",2015]');
    expect(out.warnings).toEqual([
      { line: 6, message: "Domaine Vale Les Pierres 2016 has no id and matches 2 different ids; 1 row was kept separate." },
      { line: 7, message: "Producer and wine name are both missing." },
    ]);
  });

  it("does not repeat a producer or vintage the name already has", () => {
    const out = rollupWine(
      rows({ producer: "Vale", name: "vale Brut 2015", vintage: 2015 }, { producer: "Val", name: "Valley Red" }, { producer: "Ch\u00e2teau Solo", vintage: 2001 }, { name: "A".repeat(300), vintage: 1999 }),
    );
    expect(out.entries.map((e) => e.name)).toEqual([`${"A".repeat(195)} 1999`, "Ch\u00e2teau Solo 2001", "Val Valley Red", "vale Brut 2015"]);
  });
});
