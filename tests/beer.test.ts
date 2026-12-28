import { describe, expect, it } from "vitest";
import { rollupBeer, type BeerRow } from "@/domain/beer";

const rows = (...list: Omit<BeerRow, "line">[]): BeerRow[] => list.map((r, i) => ({ line: i + 2, ...r }));

describe("rollupBeer", () => {
  it("makes one entry per beer from a flight with repeated pours", () => {
    const out = rollupBeer(
      rows(
        { beerId: "1", checkinId: "a", brewery: "North Fen", name: "Pale", style: "Pale Ale", abv: 6.5, tastedOn: "2024-03-02" },
        { beerId: "1", checkinId: "b", brewery: "North Fen", name: "Pale", tastedOn: "2024-03-02" },
        { beerId: "1", checkinId: "a", brewery: "North Fen", name: "Pale", tastedOn: "2024-03-02" },
        { beerId: "2", checkinId: "c", brewery: "North Fen", name: "Stout", tastedOn: "2023-01-09" },
        { beerId: "1", checkinId: "d", brewery: "North Fen", name: "Pale", tastedOn: "2022-07-01" },
      ),
    );
    expect(out.entries).toEqual([
      {
        identity: "beer:id:1",
        name: "Pale",
        subtitle: "North Fen · Pale Ale · 6.5% ABV",
        facets: { brewery: "North Fen", style: "Pale Ale", abv: 6.5, checkins: 3, firstTasted: "2022-07-01", lastTasted: "2024-03-02" },
      },
      expect.objectContaining({ identity: "beer:id:2", name: "Stout", subtitle: "North Fen" }),
    ]);
    expect(out.counts).toEqual({ rows: 5, entries: 2, merged: 3, skipped: 0, ambiguous: 0, duplicates: 1 });
    expect(out.warnings).toEqual([]);
  });

  it("keeps breweries, variants and years apart, ignoring only case, whitespace and Unicode form", () => {
    const out = rollupBeer(
      rows(
        { brewery: "North Fen", name: "Ros\u00e9 Saison" },
        { brewery: " north  FEN ", name: "Rose\u0301 saison" },
        { brewery: "Tall Pine", name: "Ros\u00e9 Saison" },
        { brewery: "Tall Pine", name: "Ros\u00e9 Saison", variant: "Gin Barrel" },
        { brewery: "Tall Pine", name: "Ros\u00e9 Saison 2021" },
      ),
    );
    expect(out.entries.map((e) => [e.name, e.subtitle, e.facets.checkins])).toEqual([
      ["Ros\u00e9 Saison", "North Fen", 2],
      ["Ros\u00e9 Saison", "Tall Pine", 1],
      ["Ros\u00e9 Saison (Gin Barrel)", "Tall Pine", 1],
      ["Ros\u00e9 Saison 2021", "Tall Pine", 1],
    ]);
  });

  it("joins a row without an id only when exactly one id matches", () => {
    const out = rollupBeer(
      rows(
        { brewery: "North Fen", name: "Pale" },
        { beerId: "1", brewery: "North Fen", name: "Pale" },
        { beerId: "2", brewery: "North Fen", name: "Mild" },
        { beerId: "3", brewery: "North Fen", name: "Mild" },
        { brewery: "North Fen", name: "Mild" },
        { brewery: "North Fen", name: "mild" },
        { brewery: "North Fen", name: "Porter" },
        { brewery: "North Fen", name: "" },
      ),
    );
    expect(out.entries.map((e) => [e.identity, e.facets.checkins])).toEqual([
      ["beer:id:2", 1],
      ["beer:id:3", 1],
      ['beer:name:["north fen","mild",""]', 2],
      ["beer:id:1", 2],
      ['beer:name:["north fen","porter",""]', 1],
    ]);
    expect(out.warnings).toEqual([
      { line: 6, message: "North Fen Mild has no id and matches 2 different ids; 2 rows were kept separate." },
      { line: 9, message: "Beer name is missing." },
    ]);
    expect(out.counts).toMatchObject({ entries: 5, merged: 2, skipped: 1, ambiguous: 2 });
  });

  it("omits what is missing and caps published text", () => {
    const out = rollupBeer(rows({ name: "A".repeat(300) }, { name: "B", abv: 0 }, { name: "C".repeat(300), variant: "Rum" }));
    expect(out.entries.map((e) => [e.name.length, e.subtitle])).toEqual([
      [200, null],
      [1, "0% ABV"],
      [200, null],
    ]);
    expect(out.entries[2].name.endsWith("C (Rum)")).toBe(true);
  });
});
