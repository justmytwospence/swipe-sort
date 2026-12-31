// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { emptySelection, keptSelection, requestRow, type Selection } from "@/client/importAdapters";
import { OUTLINE_MAX_POINTS } from "@/domain/itemDetails";
import { pileOf, readRows } from "./adapter-support";
import { freshDb, seedAccount, sessionFor, testEnv } from "./support";

const at = (i: number, dLat = 0) => ({ lat: 40.1234 + dLat + i * 0.001, lon: -105.4321 + Math.sin(i / 4) * 0.004 });
const pts = (tag: string, start: string | null, dLat = 0, ele = true) =>
  Array.from({ length: 30 }, (_, i) => {
    const p = at(i, dLat);
    return `<${tag} lat="${p.lat}" lon="${p.lon}">${ele ? `<ele>${2000 + i * 10}</ele>` : ""}${start ? `<time>${new Date(Date.parse(start) + i * 60000).toISOString()}</time>` : ""}</${tag}>`;
  }).join("");
const gpx = (name: string, body: string) => new File([`<?xml version="1.0"?><gpx version="1.1" creator="t" xmlns="http://www.topografix.com/GPX/1/1">${body}</gpx>`], name);
const planned = gpx("home-address.gpx", `<rte><name>Skyline Trail</name>${pts("rtept", null)}</rte>`);
const first = gpx("a.gpx", `<trk><name>Skyline Trail</name><trkseg>${pts("trkpt", "2026-05-01T15:00:00Z")}</trkseg></trk>`);
const second = gpx("b.gpx", `<trk><name>Skyline Trail 2026-06-01</name><trkseg>${pts("trkpt", "2026-06-01T15:00:00Z")}</trkseg></trk>`);
const other = gpx("c.gpx", `<trk><name>Creek Loop</name><trkseg>${pts("trkpt", "2026-07-01T15:00:00Z", 0.5, false)}</trkseg></trk>`);
const third = gpx("d.gpx", `<trk><name>Skyline Trail</name><trkseg>${pts("trkpt", "2026-08-01T15:00:00Z")}</trkseg></trk>`);

describe("trails and hikes", () => {
  let session: string;
  beforeEach(async () => {
    testEnv();
    const base = await freshDb();
    session = await sessionFor(base, await seedAccount(base));
  });

  it("is one trail or two hikes, and the same file twice adds nothing", async () => {
    const files = [planned, first, second, second, other];
    const { preview } = await readRows("trails", files);
    expect(preview.suggestions).toHaveLength(1);
    const merges = [preview.suggestions[0].id];
    expect((await readRows("trails", files, { merges })).rows.map((r) => r.name).sort()).toEqual(["Creek Loop", "Skyline Trail"]);
    const hikes = (await readRows("trails", files, { merges, choices: { kind: "hikes" } })).rows;
    expect(hikes).toHaveLength(3);
    expect(hikes.filter((r) => r.name.startsWith("Skyline Trail"))).toHaveLength(2);
    // No elevation in the file is not a flat trail.
    expect(hikes.find((r) => r.name.startsWith("Creek"))!.subtitle).not.toContain("gain");
  });

  it("keeps a joined trail's place when a later outing joins it, and sends no route or time", async () => {
    const start = [planned, first, second, other];
    const id = (await readRows("trails", start)).preview.suggestions[0].id;
    const a = await readRows("trails", start, { merges: [id] });
    const pile = pileOf(session, "trails");
    await pile.create(a.rows);
    await pile.judge();
    const more = [...start, third];
    const grown = (await readRows("trails", more, { merges: [id] })).preview.suggestions[0].id;
    expect(grown).not.toBe(id);
    const b = await readRows("trails", more, { merges: [id, grown] });
    expect(await pile.update(b.rows)).toMatchObject({ added: [], removed: [], unchanged: 2 });
    expect((await pile.get()).events).toHaveLength(1);
    for (const secret of ["40.1", "105.4", "2026-0", "T15:", "home-address"]) expect(pile.sent.join()).not.toContain(secret);
  });

  it("keeps a correction and a comparison through an update, and no route or time anywhere", async () => {
    const start = [planned, first, second, other];
    const merges = [(await readRows("trails", start)).preview.suggestions[0].id];
    const skyline = (await readRows("trails", start, { merges })).rows.find((r) => r.name === "Skyline Trail")!;
    expect(skyline.details!.outline!.flat().length).toBeLessThanOrEqual(2 * OUTLINE_MAX_POINTS);
    const chosen: Selection = { ...emptySelection(), merges, values: { [skyline.identity!]: { distance: 10 * 1609.344, gain: null } }, edits: { [skyline.identity!]: { name: "Skyline" } } };
    const a = await readRows("trails", start, chosen);
    const pile = pileOf(session, "trails");
    await pile.create(a.rows);
    await pile.judge();

    // As it comes back from this device's storage.
    const kept = JSON.parse(JSON.stringify(keptSelection(chosen, a.preview))) as Selection;
    const b = await readRows("trails", [...start, third], kept);
    expect(b.rows.find((r) => r.identity === skyline.identity)).toMatchObject({ name: "Skyline", subtitle: "10.0 mi" });
    // The outing not joined yet is a trail of its own.
    expect(await pile.update(b.rows)).toMatchObject({ added: [{ name: "Skyline Trail" }], renamed: [], removed: [], unchanged: 2 });
    const now = await pile.get();
    expect(now.events).toHaveLength(1);
    expect(now.items.filter((i: { image: { url: string } | null }) => i.image?.url.startsWith("/api/artwork/"))).toHaveLength(3);

    const points = [0, 1].flatMap((i) => [at(i).lat, at(i).lon]);
    const encoded = [...points.map((n) => Math.round(n * 1e6)), Date.parse("2026-05-01T15:00:00Z") / 1000].map((n) => n.toString(36));
    for (const text of [JSON.stringify(kept), ...pile.sent]) {
      for (const secret of ["40.1", "105.4", "2026-0", "T15:", "home-address", "gps:recorded", ...encoded]) expect(text).not.toContain(secret);
    }
  });

  it("forgets routes kept before identities were digests", () => {
    const old: Selection = { choices: {}, filters: {}, merges: [JSON.stringify(["gps:planned:abc,def", "gps:recorded:abc,def,g"]), JSON.stringify(["gps:00ff"])], edits: { "trail:gps:planned:abc,def": { name: "A" }, "trail:text:[]": { name: "B" } }, left: ["hike:gps:unknown:abc,def", "trail:gps:00ff"] };
    expect(keptSelection(old, null)).toEqual({ choices: {}, filters: {}, merges: [JSON.stringify(["gps:00ff"])], edits: { "trail:text:[]": { name: "B" } }, left: ["trail:gps:00ff"] });
  });

  it("applies corrections in either unit, before the filters", async () => {
    const files = [new File(["Trail,Distance,Elevation Gain\nRim Walk,5 mi,1000 ft\nLake Path,2 mi,\nMesa,,\n"], "trails.csv")];
    const of = async (s: Partial<Selection>) => Object.fromEntries((await readRows("trails", files, s)).rows.map((r) => [r.name, r]));
    const before = await of({});
    // Saved by a version that had no corrections.
    const { values: none, ...older } = { ...emptySelection(), values: undefined };
    expect(none).toBeUndefined();
    expect((await of(older))["Rim Walk"]).toEqual(before["Rim Walk"]);

    const values: Selection["values"] = { [before["Rim Walk"].identity!]: { distance: 12_000, gain: null }, [before["Lake Path"].identity!]: { gain: 304.8 }, [before.Mesa.identity!]: { distance: 0 } };
    const miles = await of({ values });
    const km = await of({ values, choices: { units: "metric" } });
    expect(Object.values(miles).map((r) => [r.name, r.subtitle])).toEqual([["Lake Path", "2.0 mi · 1,000 ft gain"], ["Mesa", null], ["Rim Walk", "7.5 mi"]]);
    expect(Object.values(km).map((r) => [r.name, r.subtitle])).toEqual([["Lake Path", "3.2 km · 305 m gain"], ["Mesa", null], ["Rim Walk", "12.0 km"]]);
    expect(Object.values(miles).map((r) => r.identity)).toEqual(Object.values(before).map((r) => r.identity));
    expect(km["Rim Walk"].facets).toMatchObject({ distance: 12, gain: null });

    const within = async (units: string, filters: Selection["filters"]) => Object.keys(await of({ values, filters, choices: { units } }));
    expect(await within("imperial", { distance: { min: "7" } })).toEqual(["Rim Walk"]);
    expect(await within("metric", { distance: { min: "11", max: "13" } })).toEqual(["Rim Walk"]);
    expect(await within("imperial", { gain: { min: "0" } })).toEqual(["Lake Path"]);
  });

  it("offers a route walked the other way, and filters by list", async () => {
    const back = gpx("back.gpx", `<trk><name>Afternoon Walk</name><trkseg>${Array.from({ length: 30 }, (_, i) => `<trkpt lat="${at(29 - i).lat}" lon="${at(29 - i).lon}"><time>2026-09-01T15:${10 + i}:00Z</time></trkpt>`).join("")}</trkseg></trk>`);
    const { preview } = await readRows("trails", [planned, back]);
    expect(preview.suggestions.map((s) => s.detail)).toEqual(["2 look like the same trail, 1 the other way round."]);
    const sheet = new File(["Trail ID,Trail,Link,List,Completed on\n7,Rim Walk,https://trails.example.com/rim?utm_source=app,Favorites,2026-05-01\n7,Rim Walk,,Done,2026-06-01\n8,Rim Walk,,Done,2026-06-02\n"], "trails.csv");
    const { rows, preview: listed } = await readRows("trails", [sheet], { filters: { list: ["Favorites"] } });
    expect([rows.length, listed.rows.length, listed.suggestions]).toEqual([1, 2, []]);
    expect(requestRow(rows[0])).toEqual({ name: "Rim Walk", details: { originalUrl: "https://trails.example.com/rim" } });
    expect((await readRows("trails", [sheet], { choices: { kind: "hikes" } })).rows).toHaveLength(3);
  });

  it("ranks a list with no tracks at all", async () => {
    const sheet = new File(["Trail,Region,Distance,Completed\nRim Walk,North,5 mi,yes\nLake Path,South,,\n"], "trails.csv");
    const { rows } = await readRows("trails", [sheet]);
    expect(rows.map((r) => r.name).sort()).toEqual(["Lake Path", "Rim Walk"]);
    expect((await readRows("trails", [sheet], { filters: { completed: ["true"] } })).rows.map((r) => r.name)).toEqual(["Rim Walk"]);
    expect((await readRows("trails", [sheet], { choices: { units: "metric" } })).rows.find((r) => r.name === "Rim Walk")!.subtitle).toContain("8.0 km");
  });
});
