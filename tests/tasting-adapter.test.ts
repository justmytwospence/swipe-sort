// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { pileOf, readRows } from "./adapter-support";
import { freshDb, seedAccount, sessionFor, testEnv } from "./support";

let session: string;
beforeEach(async () => {
  testEnv();
  const base = await freshDb();
  session = await sessionFor(base, await seedAccount(base));
});

describe("a beer log", () => {
  const log = (extra = "") => new File([`Checkin ID,Beer ID,Beer,Brewery,Style,ABV,Date,Venue,Comment,Rating\n1,b1,Pale,North,Pale Ale,5.2,2026-01-01,SECRETBAR,PRIVATE,4.25\n2,b1,Pale,North,Pale Ale,5.2,2026-01-01,SECRETBAR,PRIVATE,3.75\n3,b2,Pale,South,Pale Ale,,2026-02-02,SECRETBAR,PRIVATE,4\n4,b3,Stout,North,Stout,9,2026-03-03,SECRETBAR,PRIVATE,5\n${extra}`], "log.csv");

  it("is one card per beer, and a newer log keeps the ranking", async () => {
    const { rows, preview } = await readRows("beer", [log()]);
    expect(rows.map((r) => [r.name, r.subtitle]).sort()).toEqual([["Pale", "North · Pale Ale · 5.2% ABV"], ["Pale", "South · Pale Ale"], ["Stout", "North · Stout · 9% ABV"]]);
    expect(preview.summary).toBe("4 rows, 3 beers");
    const pile = pileOf(session, "beer");
    await pile.create(rows);
    await pile.judge();
    const newer = await readRows("beer", [log("5,b1,Pale,North,Pale Ale,5.4,2026-04-04,SECRETBAR,PRIVATE,1\n6,b4,Sour,West,Sour,6,2026-04-04,SECRETBAR,PRIVATE,2\n")]);
    expect(await pile.update(newer.rows)).toMatchObject({ added: [{ name: "Sour" }], renamed: [{ to: { subtitle: "North · Pale Ale · 5.4% ABV" } }], removed: [], unchanged: 2 });
    expect((await pile.get()).events).toHaveLength(1);
    for (const secret of ["SECRETBAR", "PRIVATE", "2026-0", "4.25", "3.75"]) expect(pile.sent.join()).not.toContain(secret);
  });

  it("filters by style and how often", async () => {
    expect((await readRows("beer", [log()], { filters: { checkins: { min: "2" } } })).rows.map((r) => r.subtitle)).toEqual(["North · Pale Ale · 5.2% ABV"]);
    expect((await readRows("beer", [log()], { filters: { style: ["Stout"] } })).rows).toHaveLength(1);
  });
});

describe("a wine log", () => {
  const cellar = (extra = "") => new File([`Producer,Wine,Vintage,Appellation,Region,Quantity,Tasted,Price,Location\nHill,Reserve,2015,Rioja,Spain,6,,PRICE-99,BIN-7\nHill,Reserve,2015,Rioja,Spain,6,,PRICE-99,BIN-7\nHill,Reserve,2016,Rioja,Spain,0,2026-01-01,PRICE-99,BIN-7\nHill,Brut,NV,Cava,Spain,1,2026-02-02,PRICE-99,BIN-7\n${extra}`], "cellar.csv");

  it("compares vintages apart, tells tasted from owned and keeps decisions through an update", async () => {
    const all = await readRows("wine", [cellar()]);
    expect(all.rows.map((r) => r.name).sort()).toEqual(["Hill Brut NV", "Hill Reserve 2015", "Hill Reserve 2016"]);
    const only = async (filters: Record<string, string[]>) => (await readRows("wine", [cellar()], { filters })).rows.map((r) => r.name).sort();
    expect(await only({ tasted: ["true"] })).toEqual(["Hill Brut NV", "Hill Reserve 2016"]);
    expect(await only({ inCellar: ["true"] })).toEqual(["Hill Brut NV", "Hill Reserve 2015"]);
    const pile = pileOf(session, "wine");
    await pile.create(all.rows);
    await pile.judge();
    const newer = await readRows("wine", [cellar("Hill,Reserve,2017,Rioja,Spain,3,,PRICE-99,BIN-7\n")]);
    expect(await pile.update(newer.rows)).toMatchObject({ added: [{ name: "Hill Reserve 2017" }], renamed: [], removed: [], unchanged: 3 });
    expect((await pile.get()).events).toHaveLength(1);
    for (const secret of ["PRICE-99", "BIN-7", "2026-0"]) expect(pile.sent.join()).not.toContain(secret);
  });

  it("needs a wine or a producer", async () => {
    expect((await readRows("wine", [new File(["Vintage,Region\n2015,Spain\n2016,Spain\n"], "x.csv")])).preview.errors).toEqual(["Choose the column with the wine or its producer."]);
  });
});
