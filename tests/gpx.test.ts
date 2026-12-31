// @vitest-environment jsdom
// GPX parsing: what is planned or recorded, what gets measured, and what is refused.
import { describe, expect, it } from "vitest";
import { ImportFileError } from "@/client/import";
import { GPX_MAX_BYTES, parseGpx, readGpx } from "@/client/gpx";

type P = { lat: number; lon: number; ele?: number | string; time?: string };
const pt = (tag: string) => (p: P) => `<${tag} lat="${p.lat}" lon="${p.lon}">${p.ele == null ? "" : `<ele>${p.ele}</ele>`}${p.time ? `<time>${p.time}</time>` : ""}</${tag}>`;
const trk = (name: string, ...segs: P[][]) => `<trk><name>${name}</name>${segs.map((s) => `<trkseg>${s.map(pt("trkpt")).join("")}</trkseg>`).join("")}</trk>`;
const rte = (name: string, pts: P[]) => `<rte><name>${name}</name>${pts.map(pt("rtept")).join("")}</rte>`;
const gpx = (body: string) => `<?xml version="1.0"?><gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1">${body}</gpx>`;

/** A line due north, about 111 m per step. */
const line = (n: number, f: (i: number) => Partial<P> = () => ({}), lat = 10): P[] => Array.from({ length: n }, (_, i) => ({ lat: lat + i * 0.001, lon: 20, ...f(i) }));
const at = (i: number) => `2024-05-01T08:${String(i).padStart(2, "0")}:00Z`;
const failure = (text: string) => {
  try {
    parseGpx(text);
  } catch (e) {
    return e as Error;
  }
  throw new Error("parsed");
};

describe("GPX files", () => {
  it("tells routes, recordings and undated tracks apart", () => {
    const g = parseGpx(gpx(rte("Plan", line(3)) + trk("Hike", line(3, (i) => ({ time: at(i) }))) + trk("Export", line(3)) + trk("Stamped", line(3, () => ({ time: at(0) })))));
    expect(g.entries.map((e) => [e.name, e.kind, e.completed, e.date])).toEqual([
      ["Plan", "planned", false, null],
      ["Hike", "recorded", true, "2024-05-01"],
      ["Export", "unknown", null, null],
      ["Stamped", "unknown", null, null],
    ]);
    expect(g.counts).toEqual({ planned: 1, recorded: 1, unknown: 2, skipped: 0, badPoints: 0 });
    expect(g.warnings.join()).toMatch(/2 tracks have no timestamps/);
  });

  it("dates a recording by the day where it started", () => {
    const evening = (i: number) => ({ lon: -120, time: `2024-05-02T01:0${i}:00Z` });
    expect(parseGpx(gpx(trk("Dusk", line(3, evening)))).entries[0].date).toBe("2024-05-01");
  });

  it("measures distance within segments, never across a gap", () => {
    const [whole] = parseGpx(gpx(trk("A", line(5)))).entries;
    const [split] = parseGpx(gpx(trk("A", line(3), line(3, undefined, 11)))).entries;
    expect(whole.distanceM).toBeGreaterThan(440);
    expect(whole.distanceM).toBeLessThan(450);
    expect(split.distanceM).toBe(whole.distanceM);
    expect(split.segments).toHaveLength(2);
  });

  it("counts climbs, not jitter or the jump over a gap", () => {
    const gain = (...segs: P[][]) => parseGpx(gpx(trk("A", ...segs))).entries[0].gainM;
    expect(gain(line(11, (i) => ({ ele: 100 + i * 10 })))).toBe(100);
    expect(gain(line(11, (i) => ({ ele: 100 + (i <= 5 ? i : 10 - i) * 20 })))).toBe(100);
    expect(gain(line(40, (i) => ({ ele: 100 + (i % 2) * 3 })))).toBe(0);
    expect(gain(line(3, () => ({ ele: 100 })), line(3, () => ({ ele: 500 }), 11))).toBe(0);
  });

  it("leaves gain blank without enough elevation", () => {
    const gain = (f: (i: number) => Partial<P>) => parseGpx(gpx(trk("A", line(21, f)))).entries[0].gainM;
    expect(gain(() => ({}))).toBeNull();
    expect(gain(() => ({ ele: 0 }))).toBeNull();
    expect(gain((i) => (i < 10 ? { ele: 100 + i * 10 } : {}))).toBeNull();
    expect(gain((i) => (i ? { ele: 100 + i * 10 } : { ele: "" }))).toBe(190);
    expect(parseGpx(gpx(trk("A", line(3)))).warnings.join()).toMatch(/too little elevation/);
  });

  it("skips empty tracks and points without a position", () => {
    const g = parseGpx(gpx(trk("One", line(1)) + `<trk><trkseg><trkpt lat="1"/><trkpt lat="" lon=""/><trkpt lat="91" lon="0"/><trkpt lat="1" lon="1"/><trkpt lat="1.01" lon="1"/></trkseg></trk>`));
    expect(g.entries).toHaveLength(1);
    expect(g.entries[0]).toMatchObject({ name: null, segments: [{ length: 2 }] });
    expect(g.counts).toMatchObject({ skipped: 1, badPoints: 3 });
    expect(parseGpx(gpx(`<wpt lat="1" lon="1"/>`)).warnings).toEqual(["This file has no tracks or routes."]);
  });

  it("refuses unsafe, broken, foreign and oversized files without quoting them", () => {
    const secret = "51.123456";
    const bad = [
      `<?xml version="1.0"?><!DOCTYPE gpx [<!ENTITY a "${secret}">]><gpx><trk><name>&a;</name></trk></gpx>`,
      gpx(`<trk><name>${secret}</trk>`),
      `<kml><name>${secret}</name></kml>`,
      secret,
      "",
      " ".repeat(GPX_MAX_BYTES + 1),
      "é".repeat(GPX_MAX_BYTES / 2 + 1),
    ].map(failure);
    expect(bad.map((e) => e.message.match(/document type|damaged|isn't a GPX|25 MB/)?.[0])).toEqual(["document type", "damaged", "isn't a GPX", "damaged", "damaged", "25 MB", "25 MB"]);
    for (const e of bad) {
      expect(e).toBeInstanceOf(ImportFileError);
      expect(e.message).not.toContain(secret);
    }
  });

  it("takes a link from the track, or else from the file", () => {
    const at = (href: string) => `<link href="${href}"><text>x</text></link>`;
    const page = "https://trails.example.com/trail/";
    const of = (meta: string, body: string) => parseGpx(gpx(`<metadata>${meta}</metadata>${body}`)).entries.map((e) => e.url);
    const own = trk("A", line(3)).replace("<trkseg>", `${at(`${page}a`)}<trkseg>`);
    const planned = rte("B", line(3)).replace("<rtept", `${at("https://www.garmin.com/")}${at(`${page}b`)}<rtept`);
    expect(of(at(`${page}all`), planned + own + trk("C", line(3)))).toEqual([`${page}b`, `${page}a`, `${page}all`]);
    expect(of(`<author>${at(`${page}me`)}</author>`, trk("C", line(3)))).toEqual([null]);
    expect(parseGpx(gpx(trk("C", line(3)))).entries[0].url).toBeNull();
  });

  it("digests the identity it hands on", async () => {
    const text = gpx(trk("A", line(4, (i) => ({ time: at(i) }))) + rte("B", line(4)));
    const [a, b] = (await readGpx(text)).entries;
    expect([a.identity, b.identity]).toEqual([expect.stringMatching(/^gps:[0-9a-f]{64}$/), expect.stringMatching(/^gps:[0-9a-f]{64}$/)]);
    expect(a.identity).not.toBe(b.identity);
    expect((await readGpx(text)).entries[0].identity).toBe(a.identity);
    expect(a.segments).toEqual(parseGpx(text).entries[0].segments);
  });

  it("gives the same identity on every read, whatever the name", () => {
    const pts = line(4, (i) => ({ time: at(i) }));
    const id = (s: string) => parseGpx(gpx(s)).entries[0].identity;
    expect(id(trk("A", pts))).toBe(id(trk("B", pts)));
    expect(id(trk("A", pts))).not.toBe(id(trk("A", line(4, (i) => ({ time: at(i + 1) })))));
    expect(id(trk("A", pts))).not.toBe(id(trk("A", pts.slice(0, 2), pts.slice(2))));
  });
});
