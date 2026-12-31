// @vitest-environment jsdom
// Trails and hikes: duplicates, suggested groups, one entry per trail or outing, and sheet rows.
import { describe, expect, it } from "vitest";
import { parseGpx } from "@/client/gpx";
import { toSheet } from "@/client/import";
import { ItemDetails, OUTLINE_MAX_POINTS } from "@/domain/itemDetails";
import { buildHikes, buildTrails, collapseDuplicates, detectTrailColumns, publicName, routeOutline, suggestGroups, trailLink, trailsFromSheet, trailSubtitle, type GeoPoint, type TrailInput } from "@/domain/trails";

type XY = [number, number];
const LAT = 40.123456;
const LON = -105.654321;
/** Metres east and north of a made-up trailhead. */
const place = ([x, y]: XY) => ({ lat: LAT + y / 111_195, lon: LON + x / (111_195 * Math.cos((LAT * Math.PI) / 180)) });
/** Points every 25 m or so along the corners, each moved up to `noise` metres. */
function path(corners: XY[], noise = 0): XY[] {
  const out: XY[] = [corners[0]];
  for (let i = 1; i < corners.length; i++) {
    const [a, b] = [corners[i - 1], corners[i]];
    const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 25));
    for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out.map(([x, y], i) => [x + noise * Math.sin(i * 1.7), y + noise * Math.cos(i * 2.3)]);
}
const LOOP: XY[] = [[0, 0], [0, 1500], [1500, 1500], [1500, 0], [0, 0]];
const OTHER_LOOP: XY[] = [[0, 0], [0, -1500], [-1500, -1500], [-1500, 0], [0, 0]];
const LINE: XY[] = [[0, 0], [800, 1200], [900, 3000]];

const point = (tag: string, start?: string) => (p: XY, i: number) => {
  const { lat, lon } = place(p);
  return `<${tag} lat="${lat}" lon="${lon}"><ele>${2000 + i}</ele>${start ? `<time>${new Date(Date.parse(start) + i * 20_000).toISOString()}</time>` : ""}</${tag}>`;
};
const route = (name: string, pts: XY[]) => `<rte><name>${name}</name>${pts.map(point("rtept")).join("")}</rte>`;
const track = (name: string, pts: XY[], start?: string) => `<trk><name>${name}</name><trkseg>${pts.map(point("trkpt", start)).join("")}</trkseg></trk>`;
const read = (...body: string[]) => parseGpx(`<gpx xmlns="http://www.topografix.com/GPX/1/1">${body.join("")}</gpx>`).entries;

const plan = () => route("Skyline Loop", path(LOOP));
const first = () => track("Skyline Loop 2024-05-01", path(LOOP, 8), "2024-05-01T16:00:00Z");
const second = () => track("Morning Hike", path(LOOP, 6), "2024-06-12T16:00:00Z");
const three = () => read(plan(), first(), second());
const rows = (...raw: string[][]) => {
  const sheet = toSheet(raw);
  return trailsFromSheet(sheet, true, detectTrailColumns(raw[0]));
};
const row = (over: Partial<TrailInput>): TrailInput => ({ identity: `text:${JSON.stringify(over)}`, kind: "text", name: null, region: null, difficulty: null, distanceM: null, gainM: null, completed: null, date: null, segments: [], ...over });

describe("a planned route and two recordings", () => {
  it("is one trail and two hikes once the suggestion is confirmed", () => {
    const entries = three();
    const { groups } = suggestGroups(entries);
    expect(groups).toEqual([{ name: "Skyline Loop", members: [entries[0].identity, expect.any(String), expect.any(String)], reversed: [] }]);

    const confirmed = groups.map((g) => g.members);
    const trails = buildTrails(entries, confirmed);
    expect(trails.entries).toHaveLength(1);
    expect(trails.entries[0]).toMatchObject({ identity: entries[0].identity, name: "Skyline Loop", subtitle: "3.7 mi · 790 ft gain", facets: { completed: true, date: "2024-06-12" } });
    expect(trails.counts).toEqual({ input: 3, duplicates: 0, merged: 2, skipped: 0, ambiguous: 0 });

    const hikes = buildHikes(entries, confirmed);
    expect(hikes.entries.map((e) => [e.name, e.facets.date])).toEqual([["Skyline Loop, outing 1", "2024-05-01"], ["Skyline Loop, outing 2", "2024-06-12"]]);
    expect(hikes.counts).toMatchObject({ merged: 0, skipped: 1 });
  });

  it("never applies a suggestion by itself", () => {
    expect(buildTrails(three()).entries).toHaveLength(3);
    expect(buildHikes(three()).entries.map((e) => e.name)).toEqual(["Skyline Loop", "Morning Hike"]);
  });

  it("collapses the same file imported twice", () => {
    const once = three();
    const twice = [...three(), ...three()];
    const groups = suggestGroups(twice).groups;
    expect(groups).toEqual(suggestGroups(once).groups);
    const confirmed = groups.map((g) => g.members);
    for (const build of [buildTrails, buildHikes]) {
      expect(build(twice, confirmed).entries).toEqual(build(once, confirmed).entries);
      expect(build(twice, confirmed).counts.duplicates).toBe(3);
      expect(build(twice, confirmed).warnings[0]).toBe("3 exact duplicates were merged.");
    }
  });

  it("finds the same trail again from any one of its files, in any order", () => {
    const entries = three();
    const confirmed = [suggestGroups(entries).groups[0].members];
    const id = buildTrails(entries, confirmed).entries[0].identity;
    for (const e of read(second())) expect(buildTrails([e], confirmed).entries[0].identity).toBe(id);
    const flipped = [...three()].reverse();
    expect(suggestGroups(flipped)).toEqual(suggestGroups(entries));
    expect(buildTrails(flipped, confirmed).entries).toEqual(buildTrails(entries, confirmed).entries);
    expect(buildHikes(flipped, confirmed).entries).toEqual(buildHikes(entries, confirmed).entries);
  });

  it("publishes no coordinate, time or date", () => {
    const entries = [...three(), ...read(track(`Camp ${place([0, 0]).lat}, ${place([0, 0]).lon} at 08:15`, path(LINE), "2024-07-04T14:15:00Z"))];
    const s = suggestGroups(entries);
    const confirmed = s.groups.map((g) => g.members);
    for (const b of [buildTrails(entries, confirmed), buildHikes(entries, confirmed)]) {
      const open = JSON.stringify([b.entries.map((e) => [e.name, e.subtitle]), b.warnings, b.counts, s.warnings]);
      expect(open).not.toMatch(/40\.1|105\.6|2024|08:15|16:00/);
      expect(open).toContain("Camp");
      expect(JSON.stringify(b.entries.map((e) => e.facets))).not.toMatch(/40\.1|105\.6|T\d\d:/);
    }
  });
});

describe("suggested groups", () => {
  it("keep a different loop from the same trailhead apart, even with the same name", () => {
    expect(suggestGroups(read(route("Trailhead Loop", path(LOOP)), route("Trailhead Loop", path(OTHER_LOOP)))).groups).toEqual([]);
    // Half shared, same length: the south side differs.
    const inner: XY[] = [[0, 0], [0, 1500], [-1500, 1500], [-1500, 0], [0, 0]];
    expect(suggestGroups(read(route("Trailhead Loop", path(LOOP)), route("Trailhead Loop", path(inner)))).groups).toEqual([]);
  });

  it("include a reversed route and say so", () => {
    for (const shape of [LOOP, LINE]) {
      const [a, b] = read(route("Ridge", path(shape)), track("Afternoon Walk", path([...shape].reverse(), 5), "2024-05-01T16:00:00Z"));
      expect(suggestGroups([b, a]).groups).toEqual([{ name: "Ridge", members: [a.identity, b.identity], reversed: [b.identity] }]);
    }
  });

  it("don't call an out and back reversed, or a loop started elsewhere", () => {
    const there: XY[] = [...LINE, ...[...LINE].reverse().slice(1)];
    const later: XY[] = [[1500, 1500], [1500, 0], [0, 0], [0, 1500], [1500, 1500]];
    for (const [a, b] of [[there, there], [LOOP, later]]) {
      const [g] = suggestGroups(read(route("Ridge", path(a)), track("Ridge", path(b, 5), "2024-05-01T16:00:00Z"))).groups;
      expect(g.members).toHaveLength(2);
      expect(g.reversed).toEqual([]);
    }
  });

  it("compare hundreds of loops from one trailhead without a long wait", () => {
    // 50 loops, each recorded 6 times a few metres apart.
    const loops = Array.from({ length: 300 }, (_, n) => {
      const k = n % 50;
      const [turn, wide] = [k * 0.7, 0.3 + (k % 7) * 0.05];
      const ring = Array.from({ length: 400 }, (_, i): XY => {
        const th = (i / 399) * 2 * Math.PI;
        const r = 800 * (1 + wide * Math.sin(2 * th + turn));
        return [r * Math.cos(th) + (k % 5) * 90, r * Math.sin(th) + Math.floor(n / 50) * 3];
      });
      return row({ identity: `gps:${n}`, kind: "unknown", segments: [ring.map((p) => ({ ...place(p), ele: null, time: null }))] });
    });
    const start = performance.now();
    const { groups } = suggestGroups(loops);
    // Well under a second here; it took several before.
    expect(performance.now() - start).toBeLessThan(4000);
    expect(groups.flatMap((g) => g.members)).toHaveLength(300);
  });

  it("match rows by specific name, region and distance", () => {
    const n = (...r: Partial<TrailInput>[]) => suggestGroups(r.map(row)).groups.map((g) => g.members.length);
    expect(n({ name: "Bear Lake" }, { name: "bear  lake 5/1/2024", region: "Colorado" })).toEqual([2]);
    expect(n({ name: "Bear Lake", region: "Utah" }, { name: "Bear Lake", region: "Colorado" })).toEqual([]);
    expect(n({ name: "Bear Lake", distanceM: 5000 }, { name: "Bear Lake", distanceM: 9000 })).toEqual([]);
    expect(n({ name: "Morning Hike", date: "2024-05-01" }, { name: "Morning Hike", date: "2024-05-02" })).toEqual([]);
  });

  it("leave a row that fits two trails for the user", () => {
    const s = suggestGroups([...read(route("Trailhead Loop", path(LOOP)), route("Trailhead Loop", path(OTHER_LOOP))), row({ name: "Trailhead Loop" })]);
    expect(s).toEqual({ groups: [], ambiguous: 1, warnings: ["1 entry matches more than one trail by name and stayed separate."] });
  });

  it("count an entry confirmed in two groups and keep the first", () => {
    const [a, b, c] = [row({ name: "A" }), row({ name: "B" }), row({ name: "C" })];
    const t = buildTrails([a, b, c], [[a.identity, b.identity, "gone"], [b.identity, c.identity]]);
    expect(t.entries.map((e) => e.name)).toEqual(["A", "C"]);
    expect(t.counts).toMatchObject({ merged: 1, ambiguous: 1 });
  });
});

describe("source ids", () => {
  const log = (...raw: string[][]) => rows(["Trail ID", "Trail", "Date hiked", "Link", "List"], ...raw).entries;
  const PAGE = "https://trails.example.com/trail/us/colorado/skyline-loop--2";

  it("make rows one trail without asking, and never one outing", () => {
    const entries = log(["7", "Skyline Loop", "2024-05-01", "", "Favorites"], ["7", "Skyline (north side)", "2024-06-12", PAGE, "Summer"], ["7", "Skyline Loop", "2024-06-12", "", "Favorites"]);
    expect(suggestGroups(entries).groups).toEqual([]);
    const [trail, ...rest] = buildTrails(entries).entries;
    expect(rest).toEqual([]);
    expect(trail).toMatchObject({ identity: "id:7", name: "Skyline Loop", url: PAGE, lists: ["Favorites", "Summer"], outline: null });
    expect(buildHikes(entries).entries.map((e) => [e.name, e.facets.date, e.lists])).toEqual([["Skyline Loop, outing 1", "2024-05-01", ["Favorites"]], ["Skyline Loop, outing 2", "2024-06-12", ["Summer", "Favorites"]]]);
  });

  it("tell outings apart by a date in the status column too", () => {
    const { entries } = rows(["Trail ID", "Trail", "Completed"], ["7", "Skyline", "2024-05-01"], ["7", "Skyline", "2024-06-12"]);
    expect([buildTrails(entries).entries.length, buildHikes(entries).entries.length]).toEqual([1, 2]);
  });

  it("keep different ids apart, even under one name", () => {
    const entries = log(["7", "Skyline Loop", "2024-05-01", "", ""], ["8", "Skyline Loop", "2024-06-12", "", ""]);
    expect(suggestGroups(entries).groups).toEqual([]);
    expect(buildTrails(entries).entries.map((e) => e.identity)).toEqual(["id:7", "id:8"]);
    // Which of the two a recording is, isn't guessed.
    const both = suggestGroups([...read(plan()), ...entries]);
    expect(both.groups).toEqual([]);
    expect(both.ambiguous).toBe(2);
  });

  it("join a recording once confirmed, and later rows with the id by themselves", () => {
    const [route] = read(plan());
    const seen = log(["7", "Skyline Loop", "2024-05-01", PAGE, ""]);
    const { groups } = suggestGroups([route, ...seen]);
    expect(groups.map((g) => g.members)).toEqual([[route.identity, "id:7"]]);
    const later = [route, ...seen, ...log(["7", "Skyline again", "2024-08-01", "", ""])];
    expect(buildTrails(later, [groups[0].members]).entries).toMatchObject([{ identity: route.identity, url: PAGE, outline: expect.any(Array) }]);
    expect(buildHikes(later, [groups[0].members]).entries).toHaveLength(2);
  });

  it("describe a recording of the same name instead of adding an outing", () => {
    const hikes = buildHikes([...read(first()), ...log(["7", "Skyline Loop", "2024-05-01", PAGE, "Favorites"])]).entries;
    expect(hikes).toMatchObject([{ url: PAGE, lists: ["Favorites"], outline: expect.any(Array) }]);
  });
});

it("keeps a link to a page, not to a front page or a place on a map", () => {
  expect(trailLink("https://www.alltrails.com/trail/us/colorado/bear-lake-trail--2?utm_source=x")).toBe("https://www.alltrails.com/trail/us/colorado/bear-lake-trail--2");
  for (const bad of ["https://www.garmin.com/", "https://maps.example.com/#map=14/40.12345/-105.65432", "https://maps.example.com/?at=40.12345%2C-105.65432", "http://localhost/a", "bear lake", null]) expect([bad, trailLink(bad)]).toEqual([bad, null]);
  const r = rows(["Trail", "Link"], ["A", "https://www.garmin.com/"], ["B", ""]);
  expect(r.warnings).toEqual(["1 link isn't a public page about one trail and was left out."]);
});

describe("outlines", () => {
  const geo = (pts: XY[], lat = LAT, lon = LON): GeoPoint[] => pts.map(([x, y]) => ({ lat: lat + y / 111_195, lon: lon + x / (111_195 * Math.cos((lat * Math.PI) / 180)), ele: 2000, time: 1_714_579_200_000 }));
  const xs = (o: number[][]) => o.flatMap((l) => l.filter((_, i) => i % 2 === 0));
  const ys = (o: number[][]) => o.flatMap((l) => l.filter((_, i) => i % 2 === 1));
  const span = (n: number[]) => [Math.min(...n), Math.max(...n)];
  const valid = (o: number[][] | null) => {
    expect(ItemDetails.safeParse({ outline: o }).error).toBeUndefined();
    return o!;
  };

  it("fit the box with their proportions kept, north up", () => {
    for (const lat of [0, 60, -45]) {
      const o = valid(routeOutline([geo(path([[0, 0], [0, 1500], [3000, 1500]]), lat)]));
      expect(o).toEqual([[0, 75, 0, 25, 100, 25]]);
    }
    expect(routeOutline([geo(path([[0, 0], [0, 2000]]))])).toEqual([[50, 100, 50, 0]]);
  });

  it("keep gaps, and all lines together within the limit", () => {
    expect(valid(routeOutline([geo([[0, 0], [400, 0]]), geo([[600, 0], [1000, 0]])]))).toEqual([[0, 50, 40, 50], [60, 50, 100, 50]]);
    const points = (o: number[][]) => o.flat().length / 2;
    const wiggly = Array.from({ length: 20_000 }, (_, i): XY => [i, 900 * Math.sin(i / 60) + (i % 3)]);
    const drawn = valid(routeOutline([geo(wiggly)]));
    expect(points(drawn)).toBeGreaterThan(50);
    // The bends that go are spread out: no quarter of it turns into a straight line.
    for (const q of [0, 25, 50, 75]) expect(xs(drawn).filter((x) => x >= q && x <= q + 25).length).toBeGreaterThan(8);
    // 50 pieces, the last 10 the shortest.
    const pieces = Array.from({ length: 50 }, (_, i): XY[] => [[i * 60, 0], [i * 60, i < 40 ? 2000 - i : 100]]);
    const some = valid(routeOutline(pieces.map((p) => geo(p))));
    expect(some).toHaveLength(OUTLINE_MAX_POINTS / 2);
    expect(Math.min(...some.map((l) => Math.abs(l[1] - l[3])))).toBeGreaterThan(50);
    const rings = Array.from({ length: 50 }, (_, i): XY[] => [[i * 60, 0], [i * 60, 900], [i * 60 + 300, 900], [i * 60, 0]]);
    expect(valid(routeOutline(rings.map((p) => geo(p)))).length).toBeGreaterThan(15);
  });

  it("say nothing about where or when", () => {
    const shape = path(LOOP, 8);
    expect(routeOutline([geo(shape)])).toEqual(routeOutline([geo(shape, LAT, 12.5)]));
    expect(routeOutline([geo(shape, 10, 179.995)])).toEqual(routeOutline([geo(shape, 10, 20)]));
    expect(xs(routeOutline([geo(shape)])!).every((n) => Number.isInteger(n))).toBe(true);
    expect([span(xs(routeOutline([geo(shape)])!)), span(ys(routeOutline([geo(shape)])!))]).toEqual([[0, 100], [0, 100]]);
  });

  it("are none without a shape", () => {
    for (const none of [[], [[]], [geo([[0, 0]])], [geo([[0, 0], [0, 0]])], [geo([[0, 0], [2, 1], [0, 3]])]]) expect(routeOutline(none)).toBeNull();
  });

  it("come from a trail's most complete path, and a hike's own", () => {
    const [route, short, long] = read(route2(), track("Ridge", path(LINE), "2024-05-01T16:00:00Z"), track("Ridge", path([...LINE, [2500, 3000]]), "2024-06-01T16:00:00Z"));
    const all = [route, short, long];
    const [trail] = buildTrails(all, [all.map((e) => e.identity)]).entries;
    expect(trail.outline).toEqual(routeOutline(long.segments));
    expect(buildHikes(all).entries.map((e) => e.outline)).toEqual([routeOutline(short.segments), routeOutline(long.segments)]);
    expect(buildTrails([row({ name: "Bear Lake", distanceM: 5000 })]).entries[0].outline).toBeNull();
  });
  const route2 = () => route("Ridge", path(LINE.slice(0, 2)));
});

describe("names and subtitles", () => {
  it.each([
    ["Skyline Loop 2024-05-01", "Skyline Loop"],
    ["2024-05-01_Skyline Loop.gpx", "Skyline Loop"],
    ["20240501_081233 Skyline", "Skyline"],
    ["Skyline (May 1st, 2024)", "Skyline"],
    ["Skyline on 5/1/24 8:15 AM", "Skyline"],
    ["Skyline - 1 May 2024 - North", "Skyline - North"],
    ["Skyline 2024", "Skyline"],
    ["Skyline 2024-05-01T08:12:33Z", "Skyline"],
    ["Lake 40.12345, -105.65432", "Lake"],
    ["Lake 40° 7' 24\" N 105° 39' W", "Lake"],
    ["May Lake", "May Lake"],
    ["March to the Sea", "March to the Sea"],
    ["Point 1982", "Point 1982"],
    ["Route 66 -- East", "Route 66 -- East"],
    ["Walk On", "Walk On"],
  ])("%s → %s", (raw, name) => expect(publicName(raw)).toBe(name));

  it("stay within 200 characters, numbered or not", () => {
    const long = "é".repeat(300);
    const b = buildHikes([row({ name: long, completed: true, date: "2024-05-01" }), row({ name: long, completed: true, date: "2024-05-02" })]);
    expect(b.entries.map((e) => e.name.length)).toEqual([200, 200]);
    expect(b.entries[1].name).toMatch(/, outing 2$/);
    expect(publicName("2024-05-01")).toBeNull();
    expect(buildTrails([row({ name: "2024-05-01" })]).entries[0].name).toBe("Untitled trail");
  });

  it("show only what is known", () => {
    expect(trailSubtitle(8369, 366)).toBe("5.2 mi · 1,200 ft gain");
    expect(trailSubtitle(8369, 366, "metric")).toBe("8.4 km · 365 m gain");
    expect(trailSubtitle(8369, null)).toBe("5.2 mi");
    expect(trailSubtitle(null, null)).toBeNull();
  });
});

describe("sheet rows", () => {
  it("find their columns by header", () => {
    expect(detectTrailColumns(["Trail Name", "Distance (km)", "Elevation Gain ft", "Date Completed", "Area", "Difficulty", "Status"])).toMatchObject({ name: 0, distance: 1, gain: 2, date: 3, region: 4, difficulty: 5, completed: 6, trailId: null });
    expect(detectTrailColumns(["ID", "Trail ID", "Trail", "Trail URL", "List name"])).toMatchObject({ name: 2, trailId: 1, link: 3, list: 4 });
    expect(detectTrailColumns(["ID", "Trail"]).trailId).toBeNull();
    expect(detectTrailColumns(["title", "Miles", "elevationGain"])).toMatchObject({ name: 0, distance: 1, gain: 2, date: null, region: null, difficulty: null, completed: null });
    expect(detectTrailColumns(["Foo", "Rating"]).name).toBeNull();
  });

  it("stay usable with only a name, and a saved trail isn't completed", () => {
    const r = rows(["Name", "Date", "Completed"], ["Bear Lake", "", ""], ["Emerald Lake", "2024-05-01", ""], ["Mills Lake", "", "no"], ["Sky Pond", "2024-06-01", "yes"], ["", "2024-06-01", ""]);
    expect(r.errors).toEqual([{ line: 6, message: "Name is missing." }]);
    expect(r.entries.map((e) => e.completed)).toEqual([null, null, false, true]);
    const trails = buildTrails(r.entries);
    expect(trails.entries.map((e) => [e.name, e.subtitle])).toEqual([["Bear Lake", null], ["Emerald Lake", null], ["Mills Lake", null], ["Sky Pond", null]]);
    const hikes = buildHikes(r.entries);
    expect(hikes.entries.map((e) => e.name)).toEqual(["Sky Pond"]);
    expect(hikes.counts.skipped).toBe(3);
  });

  it("read units from the cell, then the header, then the default", () => {
    const r = rows(["Name", "Distance (km)", "Gain"], ["A", "10", "1,200"], ["B", "5.2 mi", "300 m"], ["C", "8,5", ""], ["D", "far", "0"], ["E", "0", "-"]);
    expect(r.entries.map((e) => [e.distanceM, e.gainM])).toEqual([[10000, 365.76], [8368.59, 300], [8500, null], [null, 0], [null, null]]);
    expect(r.warnings).toEqual(["2 distances or gains have no unit and were read as miles or feet.", "1 distance couldn't be read and was left blank.", "1 elevation gain couldn't be read and was left blank."]);
    expect(r.warnings.join()).not.toContain("far");
  });

  it("read dates, and leave a day that could be a month blank", () => {
    const dates = (...d: string[]) => rows(["Name", "Date completed"], ...d.map((x, i) => [`T${i}`, x]));
    expect(dates("2024-05-01", "May 3, 2024", "4 Jun 2024", "2024-13-01").entries.map((e) => [e.date, e.completed])).toEqual([["2024-05-01", true], ["2024-05-03", true], ["2024-06-04", true], [null, null]]);
    expect(dates("5/1/2024", "5/28/2024").entries.map((e) => e.date)).toEqual(["2024-05-01", "2024-05-28"]);
    expect(dates("5/1/2024", "28/5/2024").entries.map((e) => e.date)).toEqual(["2024-01-05", "2024-05-28"]);
    const unclear = dates("5/1/2024", "4/4/2024");
    expect(unclear.entries.map((e) => [e.date, e.completed])).toEqual([[null, true], ["2024-04-04", true]]);
    expect(unclear.warnings).toEqual(["1 date could be day or month first and was left blank."]);
  });

  it("keep their identity when only the status changes, and separate outings by date", () => {
    const file = (done: string) => rows(["Name", "Distance", "Completed"], ["Bear Lake", "3", done]).entries[0];
    expect(file("").identity).toBe(file("yes").identity);
    const log = rows(["Name", "Hiked on"], ["Bear Lake", "2024-07-01"], ["Bear Lake", "2024-05-01"], ["Bear Lake", "2024-05-01"]).entries;
    expect(collapseDuplicates(log).duplicates).toBe(1);
    expect(buildHikes(log).entries.map((e) => [e.name, e.facets.date])).toEqual([["Bear Lake, outing 1", "2024-05-01"], ["Bear Lake, outing 2", "2024-07-01"]]);
  });

  it("add details to a recording instead of a second outing", () => {
    const listed = rows(["Name", "Region", "Difficulty", "Completed on"], ["Skyline Loop", "Front Range", "HARD", "2024-05-01"], ["Skyline Loop", "Front Range", "hard", "2023-05-01"]).entries;
    const hikes = buildHikes([...read(first()), ...listed]);
    expect(hikes.entries.map((e) => [e.name, e.facets.region, e.facets.difficulty, e.facets.date])).toEqual([
      ["Skyline Loop, outing 1", "Front Range", "Hard", "2023-05-01"],
      ["Skyline Loop, outing 2", "Front Range", "Hard", "2024-05-01"],
    ]);
    expect(hikes.counts.merged).toBe(1);
  });
});
