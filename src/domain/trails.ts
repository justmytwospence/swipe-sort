// Trails and hikes from GPS files and mapped sheets: collapse repeated outings, suggest which entries
// are the same trail, and build one entry per trail or per outing. Everything here runs in the
// browser. Coordinates, timestamps and dates are private: they stay in `TrailInput` and `facets.date`,
// and never reach a name, a subtitle, an outline or a warning.

import type { RowProblem, Sheet } from "@/client/import";
import { IMPORT_MAX_TEXT } from "./import";
import { originalLink, OUTLINE_MAX_POINTS, OUTLINE_SIZE } from "./itemDetails";

/** Elevation in metres, time in epoch milliseconds; null when the file has none. */
export type GeoPoint = { lat: number; lon: number; ele: number | null; time: number | null };

export type TrailKind = "planned" | "recorded" | "unknown" | "text";

/** For local filtering. `date` is `YYYY-MM-DD` and private. */
export type TrailFacets = {
  region: string | null;
  difficulty: string | null;
  distanceM: number | null;
  gainM: number | null;
  /** Null when the source doesn't say; saving a trail doesn't complete it. */
  completed: boolean | null;
  date: string | null;
};

/**
 * One route, track or sheet row. `identity` is fixed when the source is read, so correcting any other
 * field keeps it. For a GPS entry it is a digest of the geometry and times (`client/gpx.ts`), because
 * identities are kept on the device. Rows with one `trailId` are one trail, whatever they are called.
 */
export type TrailInput = TrailFacets & { identity: string; kind: TrailKind; name: string | null; segments: GeoPoint[][]; trailId?: string | null; url?: string | null; lists?: string[] };

/** `name` and `subtitle` can be published, `url` and `outline` are for the owner; the rest stays local. */
export type TrailEntry = { identity: string; name: string; subtitle: string | null; facets: TrailFacets; url: string | null; outline: number[][] | null; lists: string[] };

export type TrailBuild = {
  entries: TrailEntry[];
  /** `duplicates` were exact repeats, `merged` joined another entry, `skipped` were left out, `ambiguous` need a look. */
  counts: { input: number; duplicates: number; merged: number; skipped: number; ambiguous: number };
  warnings: string[];
};

export type Units = "imperial" | "metric";

const M_PER = { mi: 1609.344, km: 1000, m: 1, ft: 0.3048, yd: 0.9144 } as const;
type Unit = keyof typeof M_PER;

/** “1 row”, “2 rows”. */
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// ---------------------------------------------------------------------------
// Names

const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const DAY = "\\d{1,2}(?:st|nd|rd|th)?";
const YEAR = "(?:19|20)\\d{2}";
const CLOCK = "\\d{2}[:_-]?\\d{2}(?:[:_-]?\\d{2}(?:\\.\\d+)?)?(?:Z|[+-]\\d{2}:?\\d{2})?";
const between = (s: string) => new RegExp(`(?<![\\p{L}\\d])(?:${s})(?![\\p{L}\\d])`, "giu");
const digits = (s: string) => new RegExp(`(?<!\\d)(?:${s})(?!\\d)`, "giu");
// Most specific first, so a full date goes before the year inside it.
const PRIVATE = [
  /[-+]?\d{1,3}\s*°[\d\s.'"′″’”]*(?:[NSEW](?!\p{L}))?/gu,
  /[-+]?(?<!\d)\d{1,3}\.\d{2,}\s*,\s*[-+]?\d{1,3}\.\d{2,}/gu,
  /[-+]?(?<!\d)\d{1,3}\.\d{3,}(?:\s*[NSEW](?!\p{L}))?/gu,
  digits(`${YEAR}([-./_ ])\\d{1,2}\\1\\d{1,2}(?:T${CLOCK})?`),
  digits(`${YEAR}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])(?:[T_ -]?\\d{4}(?:\\d{2})?Z?)?`),
  digits("\\d{1,2}([-./_])\\d{1,2}\\1(?:\\d{4}|\\d{2})"),
  between(`${MONTH}[\\s._-]*${DAY}(?:[\\s,._-]*(?:${YEAR}|['’]\\d{2}))?`),
  between(`${DAY}[\\s._-]*(?:of\\s+)?${MONTH}(?:[\\s,._-]*(?:${YEAR}|['’]\\d{2}))?`),
  between(`${MONTH}[\\s,._-]*${YEAR}|${YEAR}[\\s,._-]*${MONTH}`),
  digits(`${YEAR}[-/](?:0?[1-9]|1[0-2])|(?:0?[1-9]|1[0-2])[-/]${YEAR}`),
  digits("\\d{1,2}:\\d{2}(?::\\d{2})?(?:\\s*[ap]\\.?m\\b\\.?)?"),
  between("\\d{1,2}\\s*[ap]\\.?m"),
  // A year on its own, but not an older number or a height: “Point 1982” and “Peak 2010 m” are names.
  digits("20[0-4]\\d(?!\\s*(?:m|ft|feet|met(?:re|er)s?)\\b)"),
];

/** At most `max` characters, never half a surrogate pair. */
const clip = (s: string, max: number) => (s.length <= max ? s : s.slice(0, max).replace(/[\uD800-\uDBFF]$/, "").trimEnd());

/** A name without dates, times, coordinates or a GPS file extension, or null when nothing is left. */
export function publicName(raw: string | null): string | null {
  const before = (raw ?? "").slice(0, 5 * IMPORT_MAX_TEXT).replace(/[\p{Cc}\s]+/gu, " ").trim();
  let s = before.replace(/\.(?:gpx|fit|tcx|kml|kmz|csv|tsv|xlsx)$/i, "");
  for (const re of PRIVATE) s = s.replace(re, " ");
  if (s !== before) {
    s = s
      .replace(/\(\s*[,;-]?\s*\)|\[\s*[,;-]?\s*\]/g, " ")
      .replace(/(?:\s*[-–—|,;:_·@/]){2,}\s*/g, " - ")
      .replace(/\s+/g, " ")
      .replace(/^[\s\-–—|,;:_·@/.]+|[\s\-–—|,;:_·@/]+$/g, "")
      .replace(/\s+(?:on|at|from)$/i, "");
  }
  return /[\p{L}\p{N}]/u.test(s) ? clip(s, IMPORT_MAX_TEXT) : null;
}

const fold = (s: string | null) =>
  (s ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const nameKey = (name: string | null) => fold(publicName(name)).replace(/\breversed?\b/g, "").replace(/\s+/g, " ").trim();

const GENERIC = new Set("my new untitled unnamed early late morning lunch midday afternoon evening sunset sunrise night weekend monday tuesday wednesday thursday friday saturday sunday hike hiking walk walking run trail track route activity workout gps map".split(" "));
/** Names like “Morning Hike” say nothing about where. */
const isGeneric = (key: string) => key.split(" ").every((w) => !w || GENERIC.has(w) || /^\d+$/.test(w));

/** Planned routes are named on purpose, recordings often by the clock. */
const RANK: Record<TrailKind, number> = { planned: 0, unknown: 1, text: 2, recorded: 3 };
const ranked = (members: TrailInput[]) => [...members].sort((a, b) => RANK[a.kind] - RANK[b.kind] || cmp(a.identity, b.identity));

function pickName(members: TrailInput[]): string | null {
  const names = ranked(members).map((m) => publicName(m.name)).filter((n) => n != null);
  return names.find((n) => !isGeneric(fold(n))) ?? names[0] ?? null;
}

// ---------------------------------------------------------------------------
// Geometry

const RAD = Math.PI / 180;
const wrap = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180;

/** Great-circle distance in metres. */
export function metresBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const h = Math.sin(((b.lat - a.lat) * RAD) / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(((b.lon - a.lon) * RAD) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** What a GPS entry is: its kind, its geometry to about 10 cm and, for a recording, its times to the second. */
export function gpsIdentity(kind: TrailKind, segments: GeoPoint[][]): string {
  const timed = kind === "recorded";
  const lines = segments.map((seg) => {
    let lat = 0;
    let lon = 0;
    let time = 0;
    return seg
      .map((p) => {
        const y = Math.round(p.lat * 1e6);
        const x = Math.round(p.lon * 1e6);
        let s = `${(y - lat).toString(36)},${(x - lon).toString(36)}`;
        lat = y;
        lon = x;
        if (timed && p.time != null) {
          const t = Math.round(p.time / 1000);
          s += `,${(t - time).toString(36)}`;
          time = t;
        }
        return s;
      })
      .join(" ");
  });
  return `gps:${kind}:${lines.join("|")}`;
}

/** A path shorter than this many metres across is someone standing still. */
const MIN_OUTLINE_M = 10;

type XY = { x: number; y: number };

/** How far each point is from the line its neighbours would make without it (Douglas-Peucker), so the most telling can go first. */
function weights(line: XY[]): number[] {
  const out = line.map(() => 0);
  const todo: [number, number, number][] = [[0, line.length - 1, Infinity]];
  for (let part = todo.pop(); part; part = todo.pop()) {
    const [from, to, most] = part;
    const [a, b] = [line[from], line[to]];
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const d2 = dx * dx + dy * dy;
    let far = 0;
    let at = -1;
    for (let i = from + 1; i < to; i++) {
      const t = d2 ? Math.min(1, Math.max(0, ((line[i].x - a.x) * dx + (line[i].y - a.y) * dy) / d2)) : 0;
      const d = Math.hypot(line[i].x - a.x - t * dx, line[i].y - a.y - t * dy);
      if (d > far) [far, at] = [d, i];
    }
    if (at < 0) continue;
    out[at] = Math.min(far, most);
    todo.push([from, at, out[at]], [at, to, out[at]]);
  }
  return out;
}

/**
 * The shape of a path as `ItemDetails.outline`: north up, in a box of whole numbers that says neither
 * where it is nor how big. Gaps stay gaps. Null when there is no shape to show.
 */
export function routeOutline(segments: GeoPoint[][]): number[][] | null {
  const o = segments.find((s) => s.length)?.[0];
  if (!o) return null;
  let [south, north] = [90, -90];
  for (const seg of segments) for (const p of seg) [south, north] = [Math.min(south, p.lat), Math.max(north, p.lat)];
  const k = Math.cos(((south + north) / 2) * RAD);
  const M = RAD * 6371008.8;
  const lines = segments.map((seg) => seg.map((p): XY => ({ x: wrap(p.lon - o.lon) * k * M, y: (o.lat - p.lat) * M })));
  const boxOf = (all: XY[][]) => {
    const b = { x: Infinity, y: Infinity, w: -Infinity, h: -Infinity };
    for (const l of all) for (const p of l) [b.x, b.y, b.w, b.h] = [Math.min(b.x, p.x), Math.min(b.y, p.y), Math.max(b.w, p.x), Math.max(b.h, p.y)];
    return { x: b.x, y: b.y, w: b.w - b.x, h: b.h - b.y, size: Math.max(b.w - b.x, b.h - b.y) };
  };
  const whole = boxOf(lines);
  if (whole.size < MIN_OUTLINE_M) return null;

  // A line needs its two ends; one that closes also needs a point between them. The longest go first.
  let room = OUTLINE_MAX_POINTS;
  const kept = lines
    .map((line, i) => ({ line, i, length: line.reduce((n, p, j) => (j ? n + Math.hypot(p.x - line[j - 1].x, p.y - line[j - 1].y) : 0), 0) }))
    .filter((l) => l.length > 0)
    .sort((a, b) => b.length - a.length || a.i - b.i)
    .flatMap((l) => {
      const [a, b] = [l.line[0], l.line[l.line.length - 1]];
      const least = Math.hypot(a.x - b.x, a.y - b.y) < whole.size * 0.02 ? 3 : 2;
      if (room < least) return [];
      room -= least;
      return [{ ...l, least }];
    })
    .sort((a, b) => a.i - b.i);
  const box = boxOf(kept.map((l) => l.line));
  const scale = OUTLINE_SIZE / box.size;

  const ready = kept.map(({ line, least }) => {
    const pts: XY[] = [];
    // Steps too small to draw go first: a day's track has tens of thousands of points.
    line.forEach((p, i) => {
      const q = { x: (p.x - box.x) * scale + (OUTLINE_SIZE - box.w * scale) / 2, y: (p.y - box.y) * scale + (OUTLINE_SIZE - box.h * scale) / 2 };
      const last = pts[pts.length - 1];
      if (!last || i === line.length - 1 || Math.hypot(q.x - last.x, q.y - last.y) >= 0.2) pts.push(q);
    });
    const w = weights(pts);
    w[0] = w[pts.length - 1] = Infinity;
    if (least === 3) {
      let top = 1;
      for (let i = 2; i < pts.length - 1; i++) if (w[i] > w[top]) top = i;
      w[top] = Infinity;
    }
    return { pts, w };
  });
  // Bends of less than a unit don't show. Equal ones, as on switchbacks, are thinned evenly rather than from one end.
  const spread = (i: number) => (i * 0.618034) % 1;
  const chosen = ready.map(() => new Set<number>());
  ready
    .flatMap(({ w }, l) => w.map((d, i) => ({ d, l, i })))
    .filter(({ d }) => d >= 0.75)
    .sort((a, b) => (a.d === b.d ? spread(a.i) - spread(b.i) : b.d - a.d))
    .slice(0, OUTLINE_MAX_POINTS)
    .forEach(({ l, i }) => chosen[l].add(i));
  const out = ready.flatMap(({ pts }, l) => {
    const line: number[] = [];
    pts.forEach((p, i) => {
      const [x, y] = [Math.round(p.x) + 0, Math.round(p.y) + 0]; // never -0
      if (chosen[l].has(i) && (line.at(-2) !== x || line.at(-1) !== y)) line.push(x, y);
    });
    return line.length > 3 ? [line] : [];
  });
  return out.length ? out : null;
}

const drawn = new WeakMap<GeoPoint[][], number[][] | null>();
/** Drawn once per path, not for each choice made about it. */
function outlineOf(e: TrailInput | undefined): number[][] | null {
  if (!e) return null;
  if (!drawn.has(e.segments)) drawn.set(e.segments, routeOutline(e.segments));
  return drawn.get(e.segments)!;
}

/** A page to go back to. Not a site's front page, nor a map address with the place in it. */
export function trailLink(raw: string | null | undefined): string | null {
  const link = originalLink(raw);
  if (!link || /\d\.\d{3,}.*\d\.\d{3,}/.test(link)) return null;
  const u = new URL(link);
  return u.pathname === "/" && !u.search && !u.hash ? null : link;
}

const SAMPLES = 400;
type Flat = { x: Float64Array; y: Float64Array };
/** `flat` is in metres from the shape's own first point. */
type Shape = { pts: { lat: number; lon: number; seg: number }[]; length: number; box: [number, number, number, number]; flat: Flat };

const flatten = (pts: Shape["pts"], o: { lat: number; lon: number }): Flat => {
  const k = Math.cos(o.lat * RAD) * RAD * 6371008.8;
  const x = new Float64Array(pts.length);
  const y = new Float64Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const lon = pts[i].lon - o.lon;
    x[i] = (lon > 180 || lon < -180 ? wrap(lon) : lon) * k;
    y[i] = (pts[i].lat - o.lat) * RAD * 6371008.8;
  }
  return { x, y };
};

/** Points at equal spacing along the segments, without crossing the gaps between them. */
function shapeOf(segments: GeoPoint[][]): Shape | null {
  const steps = segments.map((seg) => seg.map((p, i) => (i ? metresBetween(seg[i - 1], p) : 0)));
  let length = 0;
  for (const seg of steps) for (const d of seg) length += d;
  if (!length) return null;
  const pts: Shape["pts"] = [];
  const step = length / (SAMPLES - 1);
  let walked = 0;
  segments.forEach((points, seg) => {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      const d = steps[seg][i];
      if (!d) continue;
      for (let at = pts.length * step; pts.length < SAMPLES && at <= walked + d + 1e-6; at = pts.length * step) {
        const f = Math.min(1, Math.max(0, (at - walked) / d));
        pts.push({ lat: a.lat + (b.lat - a.lat) * f, lon: wrap(a.lon + wrap(b.lon - a.lon) * f), seg });
      }
      walked += d;
    }
  });
  const box: Shape["box"] = [90, 180, -90, -180];
  for (const p of pts) {
    box[0] = Math.min(box[0], p.lat);
    box[1] = Math.min(box[1], p.lon);
    box[2] = Math.max(box[2], p.lat);
    box[3] = Math.max(box[3], p.lon);
  }
  return { pts, length, box, flat: flatten(pts, pts[0]) };
}

const apart = (a: Shape, b: Shape) => {
  const y = 0.001;
  const x = y / Math.max(0.01, Math.cos(a.box[0] * RAD));
  return a.box[0] > b.box[2] + y || b.box[0] > a.box[2] + y || a.box[1] > b.box[3] + x || b.box[1] > a.box[3] + x;
};

/** Lines of `b` checked together, by the box around them. */
const RUN = 16;

/**
 * The share of `a` within `tol` metres of `b`, and how much of it runs with and against `b`; every
 * `every`th point. Null as soon as the share can't reach `least`.
 */
function cover(a: Shape, b: Shape, tol: number, least: number, every = 1): { share: number; along: number; against: number } | null {
  const A = a.flat;
  const B = flatten(b.pts, a.pts[0]);
  const [m, n] = [a.pts.length, b.pts.length];
  const boxes = new Float64Array(4 * Math.ceil((n - 1) / RUN));
  for (let r = 0; r < boxes.length; r += 4) {
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    const from = (r / 4) * RUN;
    for (let j = from; j <= Math.min(n - 1, from + RUN); j++) {
      if (B.x[j] < x0) x0 = B.x[j];
      if (B.x[j] > x1) x1 = B.x[j];
      if (B.y[j] < y0) y0 = B.y[j];
      if (B.y[j] > y1) y1 = B.y[j];
    }
    boxes[r] = x0 - tol;
    boxes[r + 1] = y0 - tol;
    boxes[r + 2] = x1 + tol;
    boxes[r + 3] = y1 + tol;
  }
  const looked = Math.ceil(m / every);
  let far = 0;
  let along = 0;
  let against = 0;
  for (let i = 0; i < m; i += every) {
    const px = A.x[i];
    const py = A.y[i];
    const seg = a.pts[i].seg;
    const from = a.pts[i - 1]?.seg === seg ? i - 1 : i;
    const to = a.pts[i + 1]?.seg === seg ? i + 1 : i;
    const hx = A.x[to] - A.x[from];
    const hy = A.y[to] - A.y[from];
    const h = Math.hypot(hx, hy);
    let hit = false;
    let hi = 0;
    let lo = 0;
    for (let r = 0; r < boxes.length; r += 4) {
      if (px < boxes[r] || py < boxes[r + 1] || px > boxes[r + 2] || py > boxes[r + 3]) continue;
      const first = (r / 4) * RUN + 1;
      for (let j = first; j < Math.min(n, first + RUN); j++) {
        if (b.pts[j - 1].seg !== b.pts[j].seg) continue;
        const qx = B.x[j - 1];
        const qy = B.y[j - 1];
        const dx = B.x[j] - qx;
        const dy = B.y[j] - qy;
        const d2 = dx * dx + dy * dy;
        const t = d2 ? Math.min(1, Math.max(0, ((px - qx) * dx + (py - qy) * dy) / d2)) : 0;
        if ((px - qx - t * dx) ** 2 + (py - qy - t * dy) ** 2 > tol * tol) continue;
        hit = true;
        const cos = h && d2 ? (hx * dx + hy * dy) / (h * Math.sqrt(d2)) : 0;
        hi = Math.max(hi, cos);
        lo = Math.min(lo, cos);
      }
    }
    if (!hit && (looked - ++far) / looked < least) return null;
    // Where `b` passes both ways (an out and back), direction says nothing.
    if (hi > 0.5 && lo > -0.5) along++;
    if (lo < -0.5 && hi < 0.5) against++;
  }
  return { share: (looked - far) / looked, along, against };
}

/** How alike two paths are (0 to 1) and whether they run opposite ways; null when their lengths or shapes differ. */
function sameShape(a: Shape, b: Shape, sameName: boolean): { overlap: number; reversed: boolean } | null {
  // A shared name earns some slack for recordings that start late or stop early.
  const [ratio, share] = sameName ? [0.7, 0.75] : [0.8, 0.9];
  if (Math.min(a.length, b.length) / Math.max(a.length, b.length) < ratio || apart(a, b)) return null;
  const tol = Math.min(50, Math.min(a.length, b.length) * 0.05);
  // A rough look rules out most neighbours cheaply.
  if (!cover(a, b, tol, share - 0.2, 16)) return null;
  const there = cover(a, b, tol, share);
  const back = there && cover(b, a, tol, share);
  if (!back) return null;
  return { overlap: Math.min(there.share, back.share), reversed: there.against > SAMPLES * 0.1 && there.against > 2 * there.along };
}

// ---------------------------------------------------------------------------
// Duplicates and suggestions

const listsOf = (members: TrailInput[]) => [...new Set(members.flatMap((m) => m.lists ?? []))];

/** What a trail is known by: its source's own ID, or the one entry. */
const trailKey = (e: TrailInput) => (e.trailId ? `id:${e.trailId}` : e.identity);

/** One entry per identity, in input order. A repeat only fills in what the first one lacks. */
export function collapseDuplicates(inputs: TrailInput[]): { entries: TrailInput[]; duplicates: number } {
  const seen = new Map<string, TrailInput>();
  for (const e of inputs) {
    const first = seen.get(e.identity);
    if (!first) {
      seen.set(e.identity, { ...e });
      continue;
    }
    first.name ??= e.name;
    first.region ??= e.region;
    first.difficulty ??= e.difficulty;
    first.distanceM ??= e.distanceM;
    first.gainM ??= e.gainM;
    first.date ??= e.date;
    first.url ??= e.url;
    first.lists = listsOf([first, e]);
    if (e.completed != null) first.completed = first.completed || e.completed;
  }
  return { entries: [...seen.values()], duplicates: inputs.length - seen.size };
}

/** Entries that look like one trail. `members[0]` is the reference that `reversed` members run against. */
export type TrailSuggestion = { name: string; members: string[]; reversed: string[] };

const sameRegion = (a: string, b: string) => !a || !b || ` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `);

/**
 * Groups for the user to confirm; nothing is merged here. Between two GPS paths the shape decides, so
 * different loops stay apart even under one name. A row without a path needs the same specific name,
 * no conflicting region and, where both are known, a similar distance. Rows with one trail ID count as
 * one entry, `id:` and the ID; two IDs are never offered as one trail.
 */
export function suggestGroups(inputs: TrailInput[]): { groups: TrailSuggestion[]; ambiguous: number; warnings: string[] } {
  type Cluster = { members: TrailInput[]; keys: Set<string>; regions: string[]; shape: Shape | null; distanceM: number | null; reversed: string[]; trailId: string | null };
  const clusters: Cluster[] = [];
  let ambiguous = 0;
  const trails = collapseDuplicates(collapseDuplicates(inputs).entries.map((e) => ({ ...e, identity: trailKey(e) }))).entries;
  const all = ranked(trails).map((e) => ({ e, shape: shapeOf(e.segments), key: nameKey(e.name), region: fold(e.region) }));
  const withId = new Map<string, typeof all>();
  for (const x of all) if (x.e.trailId) withId.set(x.key, [...(withId.get(x.key) ?? []), x]);
  const alike = (c: Cluster, { e, key, region }: (typeof all)[number]) =>
    c.keys.has(key) &&
    (!c.trailId || !e.trailId || c.trailId === e.trailId) &&
    c.regions.every((r) => sameRegion(r, region)) &&
    (!c.distanceM || !e.distanceM || Math.min(c.distanceM, e.distanceM) / Math.max(c.distanceM, e.distanceM) >= 0.8);
  for (const x of [...all.filter((x) => x.shape), ...all.filter((x) => !x.shape)]) {
    const { e, shape, key, region } = x;
    const named = !isGeneric(key);
    let into: Cluster | null = null;
    let reversed = false;
    if (shape) {
      let best = 0;
      for (const c of clusters) {
        const m = sameShape(c.shape!, shape, named && c.keys.has(key));
        if (m && m.overlap > best) {
          best = m.overlap;
          into = c;
          reversed = m.reversed;
        }
      }
    } else if (named) {
      const fits = clusters.filter((c) => alike(c, x));
      // Two IDs that fit one route: which of them it is, only you can say.
      const rival = e.trailId && fits.length === 1 && withId.get(key)!.some((y) => y.e.trailId !== e.trailId && alike({ ...fits[0], trailId: null }, y));
      if (fits.length > 1 || rival) ambiguous++;
      else into = fits[0] ?? null;
    }
    if (!into) {
      clusters.push({ members: [e], keys: new Set(named ? [key] : []), regions: region ? [region] : [], shape, distanceM: e.distanceM, reversed: [], trailId: e.trailId ?? null });
      continue;
    }
    into.members.push(e);
    if (named) into.keys.add(key);
    if (region) into.regions.push(region);
    into.distanceM ??= e.distanceM;
    into.trailId ??= e.trailId ?? null;
    if (reversed) into.reversed.push(e.identity);
  }
  const groups = clusters
    .filter((c) => c.members.length > 1)
    .map((c) => ({ name: pickName(c.members) ?? "Untitled trail", members: c.members.map((m) => m.identity), reversed: c.reversed }))
    .sort((a, b) => cmp(a.name, b.name) || cmp(a.members[0], b.members[0]));
  return { groups, ambiguous, warnings: ambiguous ? [`${plural(ambiguous, "entry matches", "entries match")} more than one trail by name and stayed separate.`] : [] };
}

// ---------------------------------------------------------------------------
// Entries

/** Distance and gain, the only details that can be published: “5.2 mi · 1,200 ft gain”. */
export function trailSubtitle(distanceM: number | null, gainM: number | null, units: Units = "imperial"): string | null {
  const [far, up, step] = units === "imperial" ? (["mi", "ft", 10] as const) : (["km", "m", 5] as const);
  const parts: string[] = [];
  if (distanceM) parts.push(`${Math.max(0.1, distanceM / M_PER[far]).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${far}`);
  if (gainM != null) parts.push(`${(Math.round(gainM / M_PER[up] / step) * step).toLocaleString("en-US")} ${up} gain`);
  return parts.length ? parts.join(" · ") : null;
}

/** The confirmed group of each trail, by `trailKey`. One named by two groups stays in the first. */
function membership(entries: TrailInput[], groups: string[][]): { of: Map<string, number>; conflicts: number } {
  const known = new Set(entries.map(trailKey));
  const of = new Map<string, number>();
  const conflicts = new Set<string>();
  groups.forEach((ids, g) => {
    for (const id of ids) {
      if (!known.has(id)) continue;
      if (!of.has(id)) of.set(id, g);
      else if (of.get(id) !== g) conflicts.add(id);
    }
  });
  return { of, conflicts: conflicts.size };
}

const conflictWarning = (n: number) => (n ? [`${plural(n, "entry is", "entries are")} in more than one confirmed group; the first group was used.`] : []);
const duplicateWarning = (n: number) => (n ? [`${plural(n, "exact duplicate was", "exact duplicates were")} merged.`] : []);
const byName = (a: TrailEntry, b: TrailEntry) => cmp(fold(a.name), fold(b.name)) || cmp(a.identity, b.identity);

/** The path to draw for a trail: the first by rank that is about as long as the longest, since a recording may start late. */
function mostComplete(order: TrailInput[]): TrailInput | undefined {
  const paths = order.filter((m) => m.segments.length);
  const longest = Math.max(...paths.map((m) => m.distanceM ?? 0));
  return paths.find((m) => (m.distanceM ?? 0) >= longest * 0.9);
}

/**
 * One entry per confirmed group, per trail ID and per other entry, by name. A group's identity is its first
 * listed member, present or not, so importing any one of its files again finds the same trail: keep
 * confirmed groups in order and append to them.
 */
export function buildTrails(inputs: TrailInput[], confirmedGroups: string[][] = [], units: Units = "imperial"): TrailBuild {
  const { entries, duplicates } = collapseDuplicates(inputs);
  const { of, conflicts } = membership(entries, confirmedGroups);
  const trails = new Map<string, TrailInput[]>();
  for (const e of entries) {
    const g = of.get(trailKey(e));
    const id = g == null ? trailKey(e) : confirmedGroups[g][0];
    const t = trails.get(id);
    if (t) t.push(e);
    else trails.set(id, [e]);
  }
  const out = [...trails].map(([identity, members]): TrailEntry => {
    const order = ranked(members);
    const first = <K extends keyof TrailFacets | "url">(k: K) => order.find((m) => m[k] != null)?.[k] ?? null;
    const done = order.filter((m) => m.completed);
    const facets: TrailFacets = {
      region: first("region"),
      difficulty: first("difficulty"),
      distanceM: first("distanceM"),
      gainM: first("gainM"),
      completed: done.length ? true : first("completed"),
      // The latest outing, or the date of a trail not done yet.
      date: (done.length ? done : order).map((m) => m.date).filter((d) => d != null).sort().at(-1) ?? null,
    };
    return { identity, name: pickName(members) ?? "Untitled trail", subtitle: trailSubtitle(facets.distanceM, facets.gainM, units), facets, url: first("url") ?? null, outline: outlineOf(mostComplete(order)), lists: listsOf(order) };
  });
  return {
    entries: out.sort(byName),
    counts: { input: inputs.length, duplicates, merged: entries.length - out.length, skipped: 0, ambiguous: conflicts },
    warnings: [...duplicateWarning(duplicates), ...conflictWarning(conflicts)],
  };
}

const startOf = (e: TrailInput) => {
  let t = Infinity;
  for (const seg of e.segments) for (const p of seg) if (p.time != null && p.time < t) t = p.time;
  return t;
};

/**
 * One entry per outing, oldest first: every recording, and every completed sheet row that isn't one
 * of those recordings. Outings that share a confirmed group, a trail ID or a name are numbered by date.
 */
export function buildHikes(inputs: TrailInput[], confirmedGroups: string[][] = [], units: Units = "imperial"): TrailBuild {
  const { entries, duplicates } = collapseDuplicates(inputs);
  const { of, conflicts } = membership(entries, confirmedGroups);
  const groupName = confirmedGroups.map((_, g) => pickName(entries.filter((e) => of.get(trailKey(e)) === g)));

  // One name in two regions is two trails.
  const regions = new Map<string, Set<string>>();
  for (const e of entries) if (e.region) regions.set(nameKey(e.name), (regions.get(nameKey(e.name)) ?? new Set()).add(fold(e.region)));
  const ids = new Map<string, Set<string>>();
  for (const e of entries) if (e.trailId) ids.set(nameKey(e.name), (ids.get(nameKey(e.name)) ?? new Set()).add(e.trailId));
  const trailOf = (e: TrailInput) => {
    const g = of.get(trailKey(e));
    if (g != null) return `group:${g}`;
    if (e.trailId) return `id:${e.trailId}`;
    const key = nameKey(e.name);
    // A recording has no ID: it belongs with the one that has its name, when only one does.
    const known = ids.get(key);
    if (known?.size === 1 && !isGeneric(key) && (regions.get(key)?.size ?? 0) <= 1) return `id:${[...known][0]}`;
    return `name:${key}:${(regions.get(key)?.size ?? 0) > 1 ? fold(e.region) : ""}`;
  };
  const trails = new Map<string, TrailInput[]>();
  for (const e of entries) {
    const k = trailOf(e);
    const t = trails.get(k);
    if (t) t.push(e);
    else trails.set(k, [e]);
  }

  let merged = 0;
  const outings: { e: TrailInput; start: number; entry: TrailEntry }[] = [];
  for (const [key, members] of trails) {
    const specific = !key.startsWith("name:") || !isGeneric(nameKey(members[0].name));
    const recorded = members.filter((e) => e.kind === "recorded");
    const rows = members.filter((e) => e.kind === "text" && e.completed);
    const extra = rows.filter((r) => !(specific && recorded.some((e) => r.date == null || r.date === e.date)));
    merged += rows.length - extra.length;
    const hikes = [...recorded, ...extra].map((e) => ({ e, start: startOf(e) })).sort(inTime);
    // Region and difficulty come from the trail when the outing lacks them and its sources agree.
    const agreed = (k: "region" | "difficulty") => {
      const values = specific ? members.map((m) => m[k]).filter((v) => v != null) : [];
      return new Set(values.map(fold)).size === 1 ? values[0] : null;
    };
    // What is said about an outing, or about its trail, by rows that aren't an outing of their own.
    const own = new Set(extra);
    const others = specific ? members.filter((m) => m.kind !== "recorded" && !own.has(m)) : [];
    const base = (key.startsWith("group:") ? groupName[Number(key.slice(6))] : key.startsWith("id:") ? pickName(members) : publicName(members[0].name)) ?? "Untitled hike";
    hikes.forEach(({ e, start }, i) => {
      const suffix = hikes.length > 1 ? `, outing ${i + 1}` : "";
      const facets: TrailFacets = { region: e.region ?? agreed("region"), difficulty: e.difficulty ?? agreed("difficulty"), distanceM: e.distanceM, gainM: e.gainM, completed: true, date: e.date };
      const about = others.filter((m) => !m.completed || m.date == null || m.date === e.date);
      const links = new Set(about.flatMap((m) => m.url ?? []));
      outings.push({ e, start, entry: { identity: e.identity, name: clip(base, IMPORT_MAX_TEXT - suffix.length) + suffix, subtitle: trailSubtitle(e.distanceM, e.gainM, units), facets, url: e.url ?? (links.size === 1 ? [...links][0] : null), outline: outlineOf(e), lists: listsOf([e, ...about]) } });
    });
  }
  const unknown = entries.filter((e) => e.kind === "unknown").length;
  const skipped = entries.length - outings.length - merged;
  const warnings = [...duplicateWarning(duplicates), ...conflictWarning(conflicts)];
  if (merged) warnings.push(`${plural(merged, "completed row matches", "completed rows match")} a recorded outing and didn't add another.`);
  if (skipped > unknown) warnings.push(`${plural(skipped - unknown, "planned or saved trail was", "planned or saved trails were")} left out: no completed outing.`);
  if (unknown) warnings.push(`${plural(unknown, "track has", "tracks have")} no timestamps, so nothing shows ${unknown === 1 ? "it was" : "they were"} hiked; left out.`);
  return { entries: outings.sort(inTime).map((o) => o.entry), counts: { input: inputs.length, duplicates, merged, skipped, ambiguous: unknown + conflicts }, warnings };
}

/** By date, then start time; undated outings last. */
function inTime(a: { e: TrailInput; start: number }, b: { e: TrailInput; start: number }): number {
  const day = cmp(a.e.date ?? "~", b.e.date ?? "~");
  return day || (a.start === b.start ? cmp(a.e.identity, b.e.identity) : a.start - b.start);
}

// ---------------------------------------------------------------------------
// Sheet rows

/** Mapped column indexes; only `name` is required. */
export type TrailColumns = Record<"name" | "region" | "difficulty" | "distance" | "gain" | "completed" | "date" | "trailId" | "link" | "list", number | null>;

const HEADERS: Record<keyof TrailColumns, string[]> = {
  name: ["name", "trail name", "trail", "hike name", "hike", "route name", "route", "activity name", "title"],
  region: ["region", "area", "park", "location", "state", "place"],
  difficulty: ["difficulty", "difficulty rating", "difficulty level", "grade", "level"],
  distance: ["distance", "total distance", "length", "trail length", "route length", "mileage", "miles", "mi", "kilometers", "kilometres", "km"],
  gain: ["elevation gain", "elev gain", "total elevation gain", "gain", "vertical gain", "total ascent", "ascent", "climb", "climbing"],
  completed: ["completed", "complete", "done", "hiked", "walked", "finished", "status"],
  date: ["date", "date completed", "completed on", "completed date", "completion date", "completed at", "date hiked", "hiked on", "hike date", "activity date", "start date"],
  // Not a bare “ID”: in a log of outings that is the outing's, and would keep each one a trail of its own.
  trailId: ["trail id", "alltrails id", "alltrails trail id", "route id"],
  link: ["link", "url", "trail link", "trail url", "alltrails link", "alltrails url", "trail page", "web page", "website"],
  list: ["list", "lists", "list name", "saved list", "collection", "folder"],
};
const UNITS: Record<string, Unit> = { mi: "mi", mile: "mi", miles: "mi", km: "km", kms: "km", kilometer: "km", kilometers: "km", kilometre: "km", kilometres: "km", m: "m", meter: "m", meters: "m", metre: "m", metres: "m", ft: "ft", foot: "ft", feet: "ft", "'": "ft", "′": "ft", yd: "yd", yds: "yd", yards: "yd" };

const words = (h: string) => fold(h.replace(/([a-z])([A-Z])/g, "$1 $2")).split(" ");
const unitOf = (h: string): Unit | null => {
  const w = words(h).find((x) => Object.hasOwn(UNITS, x));
  return w ? UNITS[w] : null;
};

/** Columns by header name, ignoring units such as “(km)”; the first of duplicates wins. */
export function detectTrailColumns(headers: string[]): TrailColumns {
  const labels = headers.map((h) => words(h));
  const full = labels.map((w) => w.join(" "));
  const bare = labels.map((w) => w.filter((x) => !Object.hasOwn(UNITS, x)).join(" "));
  const used = new Set<number>();
  const pick = (names: string[]) => {
    for (const n of names) {
      const i = full.findIndex((h, k) => !used.has(k) && (h === n || bare[k] === n));
      if (i < 0) continue;
      used.add(i);
      return i;
    }
    return null;
  };
  return { name: pick(HEADERS.name), region: pick(HEADERS.region), difficulty: pick(HEADERS.difficulty), distance: pick(HEADERS.distance), gain: pick(HEADERS.gain), completed: pick(HEADERS.completed), date: pick(HEADERS.date), trailId: pick(HEADERS.trailId), link: pick(HEADERS.link), list: pick(HEADERS.list) };
}

function parseNumber(raw: string): number | null {
  const s = raw.replace(/\s/g, "");
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return Number(s.replace(/,/g, ""));
  if (/^\d{1,3}(\.\d{3})+,\d+$/.test(s)) return Number(s.replace(/\./g, "").replace(",", "."));
  if (/^\d+,\d+$/.test(s)) return Number(s.replace(",", "."));
  return /^(\d+\.?\d*|\.\d+)$/.test(s) ? Number(s) : null;
}

/** Metres from “5.2 mi” or a bare number in the header's or the default unit; null when unreadable. */
function parseMeasure(raw: string, unit: Unit | null, fallback: Unit): { metres: number; guessed: boolean } | null {
  const m = /^[~≈+]?\s*([\d.,\s]+?)\s*([\p{L}'′]*)\.?$/u.exec(raw.trim());
  const n = m && parseNumber(m[1]);
  if (n == null || !m) return null;
  const own = m[2].toLowerCase();
  if (own && !Object.hasOwn(UNITS, own)) return null;
  const u = own ? UNITS[own] : unit;
  return { metres: Math.round(n * M_PER[u ?? fallback] * 100) / 100, guessed: !u };
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const isoDate = (y: number, m: number, d: number): string | null => {
  const year = y < 100 ? 2000 + y : y;
  const t = new Date(Date.UTC(year, m - 1, d));
  return year >= 1900 && t.getUTCFullYear() === year && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
};
const slashed = (raw: string) => /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?:[,\s].*)?$/.exec(raw);

/** `YYYY-MM-DD`, null when it isn't a date, or "ambiguous" when day and month can't be told apart. */
function parseDate(raw: string, order: "mdy" | "dmy" | null): string | null {
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/.exec(raw);
  if (m) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
  if ((m = slashed(raw))) {
    const [a, b, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (a > 12 || (b <= 12 && (a === b || order === "dmy"))) return isoDate(y, b, a);
    return b > 12 || order === "mdy" ? isoDate(y, a, b) : "ambiguous";
  }
  const month = (s: string) => MONTHS.indexOf(s.slice(0, 3).toLowerCase()) + 1;
  if ((m = new RegExp(`^(${MONTH})\\s*(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})$`, "i").exec(raw))) return isoDate(Number(m[3]), month(m[1]), Number(m[2]));
  if ((m = new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?[\\s-]*(${MONTH})[\\s,-]*(\\d{4})$`, "i").exec(raw))) return isoDate(Number(m[3]), month(m[2]), Number(m[1]));
  return null;
}

const YES = new Set(["yes", "y", "true", "1", "x", "✓", "✔", "done", "complete", "completed", "hiked", "walked", "finished"]);
const NO = new Set(["no", "n", "false", "0", "saved", "planned", "wishlist", "want to hike", "want to do", "to do", "todo", "not completed", "incomplete", "in progress"]);

export type TrailRows = { entries: TrailInput[]; errors: RowProblem[]; total: number; warnings: string[] };

/**
 * One text entry per named row. Cells that can't be read are left blank and counted. `units` applies
 * to distances and gains that name no unit, in the cell or the header.
 */
export function trailsFromSheet(sheet: Sheet, header: boolean, mapping: TrailColumns, units: Units = "imperial"): TrailRows {
  const heads = header ? (sheet.rows[0] ?? []) : [];
  const data = header ? sheet.rows.slice(1) : sheet.rows;
  const lines = header ? sheet.lines.slice(1) : sheet.lines;
  const at = (r: string[], i: number | null) => (i == null ? "" : (r[i] ?? "").trim());
  const label = (i: number | null) => (i == null ? "" : (heads[i] ?? ""));

  // One day above 12 settles the order for its whole column, unless the column mixes both.
  const orders = new Set<"mdy" | "dmy">();
  for (const r of data) {
    const m = slashed(at(r, mapping.date));
    if (m && Number(m[1]) > 12) orders.add("dmy");
    if (m && Number(m[2]) > 12) orders.add("mdy");
  }
  const order = orders.size === 1 ? [...orders][0] : null;
  // “Date completed” completes the rows it dates; a plain “Date” may be when the trail was saved.
  const datesOutings = /complet|hiked|walked|finished|hike date|activity date/.test(words(label(mapping.date)).join(" "));

  const bad = { distance: 0, gain: 0, completed: 0, date: 0, link: 0 };
  let ambiguous = 0;
  let guessed = 0;
  const entries: TrailInput[] = [];
  const errors: RowProblem[] = [];
  const measure = (r: string[], k: "distance" | "gain") => {
    const raw = at(r, mapping[k]);
    if (!raw) return null;
    const m = parseMeasure(raw, unitOf(label(mapping[k])), units === "metric" ? (k === "distance" ? "km" : "m") : k === "distance" ? "mi" : "ft");
    if (!m) bad[k]++;
    else if (m.guessed) guessed++;
    return m?.metres ?? null;
  };
  data.forEach((r, k) => {
    const name = at(r, mapping.name);
    if (!name) {
      errors.push({ line: lines[k], message: mapping.name == null ? "Choose the column with each trail's name." : "Name is missing." });
      return;
    }
    const day = (raw: string) => {
      const d = parseDate(raw, order);
      if (d === "ambiguous") ambiguous++;
      return d === "ambiguous" ? null : d;
    };
    const rawDate = at(r, mapping.date);
    let date = rawDate ? day(rawDate) : null;
    if (rawDate && !parseDate(rawDate, order)) bad.date++;
    const status = at(r, mapping.completed);
    const said = status.toLowerCase().replace(/[\s_-]+/g, " ");
    let completed = YES.has(said) ? true : NO.has(said) ? false : null;
    if (status && completed == null) {
      // A completion column may hold the date itself.
      if (parseDate(status, order)) {
        completed = true;
        date ??= day(status);
      } else bad.completed++;
    }
    if (!status && datesOutings && rawDate && parseDate(rawDate, order)) completed = true;
    const difficulty = at(r, mapping.difficulty).toLowerCase();
    const trailId = at(r, mapping.trailId) || null;
    const distance = at(r, mapping.distance).toLowerCase();
    const link = at(r, mapping.link);
    const url = trailLink(link);
    if (link && !url) bad.link++;
    const list = clip(at(r, mapping.list), IMPORT_MAX_TEXT);
    entries.push({
      // The source text, so units, corrections and a later “completed” don't make it a new trail.
      // With an ID the name isn't needed, but a date in the status column tells outings apart too.
      identity: trailId ? `text:id:${JSON.stringify([trailId, (rawDate || (parseDate(status, order) ? status : "")).toLowerCase(), distance])}` : `text:${JSON.stringify([fold(name), fold(at(r, mapping.region)), rawDate.toLowerCase(), distance])}`,
      kind: "text",
      name,
      region: clip(at(r, mapping.region), IMPORT_MAX_TEXT) || null,
      difficulty: difficulty ? clip(difficulty[0].toUpperCase() + difficulty.slice(1), IMPORT_MAX_TEXT) : null,
      distanceM: measure(r, "distance") || null,
      gainM: measure(r, "gain"),
      completed,
      date,
      segments: [],
      trailId,
      url,
      lists: list ? [list] : [],
    });
  });

  const warnings: string[] = [];
  if (guessed) warnings.push(`${plural(guessed, "distance or gain has", "distances or gains have")} no unit and ${guessed === 1 ? "was" : "were"} read as ${units === "metric" ? "kilometres or metres" : "miles or feet"}.`);
  if (ambiguous) warnings.push(`${plural(ambiguous, "date")} could be day or month first and ${ambiguous === 1 ? "was" : "were"} left blank.`);
  for (const [k, what] of [["distance", "distance"], ["gain", "elevation gain"], ["completed", "completion value"], ["date", "date"]] as const) if (bad[k]) warnings.push(`${plural(bad[k], what)} couldn't be read and ${bad[k] === 1 ? "was" : "were"} left blank.`);
  if (bad.link) warnings.push(`${plural(bad.link, "link isn't", "links aren't")} a public page about one trail and ${bad.link === 1 ? "was" : "were"} left out.`);
  return { entries, errors, total: data.length, warnings };
}
