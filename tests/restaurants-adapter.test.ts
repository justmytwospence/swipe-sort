// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { pileOf, readRows } from "./adapter-support";
import { freshDb, seedAccount, sessionFor, testEnv } from "./support";

const saved = new File(["Name,Address,City,Cuisine,Visited,Note\nNoodle Bar,1 Secret Road,Denver,Ramen,yes,PRIVATE\nNoodle Bar,99 Hidden Street,Denver,Ramen,,PRIVATE\nTaco Spot,5 Quiet Lane,Boulder,Mexican,yes,PRIVATE\nPho Place,,Denver,Vietnamese,yes,PRIVATE\n"], "saved.csv");
const visits = (extra = "") => new File([`Name,Address,City,Cuisine,Visit date\nnoodle bar,1 Secret Rd,Denver,Ramen,2026-03-04\nNoodle Bar,1 Secret Road,Denver,Ramen,2026-05-06\nDumpling House,7 Nowhere Ave,Denver,Chinese,2026-01-02\n${extra}`], "visits.csv");

describe("restaurants from several lists", () => {
  let session: string;
  beforeEach(async () => {
    testEnv();
    const base = await freshDb();
    session = await sessionFor(base, await seedAccount(base));
  });

  it("ranks visited places in one city, then takes a newer list without losing decisions", async () => {
    const filters = { city: ["Denver"], visited: ["yes"] };
    const first = await readRows("restaurants", [saved, visits()], { filters });
    // One Noodle Bar is on both lists; the other branch was never visited; the taco place is elsewhere.
    expect(first.rows.map((r) => r.name).sort()).toEqual(["Dumpling House", "Noodle Bar", "Pho Place"]);
    const pile = pileOf(session, "restaurants");
    await pile.create(first.rows);
    await pile.judge();
    const second = await readRows("restaurants", [saved, visits("Curry Corner,8 Unknown Way,Denver,Indian,2026-06-07\n")], { filters });
    expect(await pile.update(second.rows)).toMatchObject({ added: [{ name: "Curry Corner" }], renamed: [], removed: [], unchanged: 3 });
    expect((await pile.get()).events).toHaveLength(1);
    for (const secret of ["Secret", "Hidden", "Quiet", "Nowhere", "Unknown Way", "PRIVATE", "2026-0", "saved", "visits"]) expect(pile.sent.join()).not.toContain(secret);
  });

  it("joins a pair only when you say so", async () => {
    const a = new File(["Name,City\nPho Place,Denver\n"], "a.csv");
    const b = new File(["Name,City,Address\nPho Place,Denver,3 Main St\nOther,Denver,4 Main St\n"], "b.csv");
    const apart = await readRows("restaurants", [a, b]);
    expect(apart.rows).toHaveLength(3);
    expect(apart.preview.suggestions).toHaveLength(1);
    const { id } = apart.preview.suggestions[0];
    const joined = await readRows("restaurants", [a, b], { merges: [id] });
    expect(joined.rows).toHaveLength(2);
    // Still listed, so it can be undone.
    expect(joined.preview.suggestions.map((s) => s.id)).toEqual([id]);
  });
});
