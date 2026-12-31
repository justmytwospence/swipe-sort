// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { keptSelection, type Selection } from "@/client/importAdapters";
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

  it("forgets routes kept before identities were digests", () => {
    const old: Selection = { choices: {}, filters: {}, merges: [JSON.stringify(["gps:planned:abc,def", "gps:recorded:abc,def,g"]), JSON.stringify(["gps:00ff"])], edits: { "trail:gps:planned:abc,def": { name: "A" }, "trail:text:[]": { name: "B" } }, left: ["hike:gps:unknown:abc,def", "trail:gps:00ff"] };
    expect(keptSelection(old, null)).toEqual({ choices: {}, filters: {}, merges: [JSON.stringify(["gps:00ff"])], edits: { "trail:text:[]": { name: "B" } }, left: ["trail:gps:00ff"] });
  });

  it("ranks a list with no tracks at all", async () => {
    const sheet = new File(["Trail,Region,Distance,Completed\nRim Walk,North,5 mi,yes\nLake Path,South,,\n"], "trails.csv");
    const { rows } = await readRows("trails", [sheet]);
    expect(rows.map((r) => r.name).sort()).toEqual(["Lake Path", "Rim Walk"]);
    expect((await readRows("trails", [sheet], { filters: { completed: ["true"] } })).rows.map((r) => r.name)).toEqual(["Rim Walk"]);
    expect((await readRows("trails", [sheet], { choices: { units: "metric" } })).rows.find((r) => r.name === "Rim Walk")!.subtitle).toContain("8.0 km");
  });
});
