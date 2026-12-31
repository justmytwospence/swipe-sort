"use client";
// GPX files, browser side: tracks and routes become trail inputs with a distance and, where the
// elevation supports it, a gain. The points stay in memory for grouping and are never sent or kept.

import { gpsIdentity, metresBetween, plural, trailLink, type GeoPoint, type TrailInput } from "@/domain/trails";
import { ImportFileError } from "./import";

export const GPX_MAX_BYTES = 25 * 1024 * 1024;

export type Gpx = {
  entries: TrailInput[];
  /** `skipped` tracks and routes had fewer than two usable points; `badPoints` had no valid position. */
  counts: { planned: number; recorded: number; unknown: number; skipped: number; badPoints: number };
  warnings: string[];
};

/** Gain needs elevation along this share of the distance. */
const MIN_COVERAGE = 0.9;
/** Rises and dips smaller than this many metres are GPS noise. */
const JITTER_M = 5;

function* children(el: Element, name: string): Generator<Element> {
  for (let c = el.firstElementChild; c; c = c.nextElementSibling) if (c.localName === name) yield c;
}
const childText = (el: Element, name: string) => children(el, name).next().value?.textContent?.trim() ?? "";

/** The first usable `<link href>` directly under an element. */
function linkOf(el: Element | undefined): string | null {
  for (const l of el ? children(el, "link") : []) {
    const url = trailLink(l.getAttribute("href"));
    if (url) return url;
  }
  return null;
}

const DECIMAL = /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i;
const decimal = (s: string | null, min: number, max: number): number | null => {
  const t = s?.trim() ?? "";
  const n = Number(t);
  return DECIMAL.test(t) && n >= min && n <= max ? n : null;
};

/** Epoch milliseconds; a time without a zone is read as UTC, so it means the same on every device. */
function timeOf(s: string): number | null {
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?)(Z|[-+]\d\d:\d\d)?$/.exec(s);
  const t = m ? Date.parse(m[1] + (m[2] ?? "Z")) : NaN;
  return Number.isNaN(t) ? null : t;
}

function readPoint(el: Element): GeoPoint | null {
  const lat = decimal(el.getAttribute("lat"), -90, 90);
  const lon = decimal(el.getAttribute("lon"), -180, 180);
  if (lat == null || lon == null) return null;
  return { lat, lon, ele: decimal(childText(el, "ele"), -500, 9000), time: timeOf(childText(el, "time")) };
}

/** Climb from each low to the next high, ignoring swings smaller than the jitter. */
function climb(eles: number[]): number {
  let gain = 0;
  let low = eles[0];
  let high = eles[0];
  let rising = false;
  for (const e of eles) {
    if (rising) {
      high = Math.max(high, e);
      if (e <= high - JITTER_M) {
        gain += high - low;
        rising = false;
        low = e;
      }
    } else {
      low = Math.min(low, e);
      if (e >= low + JITTER_M) {
        rising = true;
        high = e;
      }
    }
  }
  return rising ? gain + high - low : gain;
}

/** Distance and gain within each segment; a gap between segments adds to neither. */
function measure(segments: GeoPoint[][]): { distanceM: number | null; gainM: number | null } {
  let distance = 0;
  let covered = 0;
  let gain = 0;
  let real = false;
  for (const seg of segments) {
    for (let i = 1; i < seg.length; i++) {
      const d = metresBetween(seg[i - 1], seg[i]);
      distance += d;
      if (seg[i - 1].ele != null && seg[i].ele != null) covered += d;
    }
    const eles = seg.map((p) => p.ele).filter((e) => e != null);
    // Zero everywhere is how some files write “no elevation”.
    if (eles.some((e) => e !== 0)) real = true;
    if (eles.length) gain += climb(eles);
  }
  return { distanceM: distance ? Math.round(distance) : null, gainM: distance && real && covered >= distance * MIN_COVERAGE ? Math.round(gain) : null };
}

/** The local day of the first point, from its longitude: GPX times are UTC, which is often the next day. */
function dayOf(segments: GeoPoint[][]): string | null {
  let first: GeoPoint | null = null;
  for (const seg of segments) for (const p of seg) if (p.time != null && (first?.time == null || p.time < first.time)) first = p;
  return first?.time == null ? null : new Date(first.time + Math.round(first.lon / 15) * 3_600_000).toISOString().slice(0, 10);
}

/** Read a GPX document, or throw an `ImportFileError` that never quotes it. */
export function parseGpx(text: string): Gpx {
  if (text.length > GPX_MAX_BYTES || new TextEncoder().encode(text).length > GPX_MAX_BYTES) throw new ImportFileError("This GPX file is larger than 25 MB. Export fewer tracks and try again.");
  // A document type can define entities that expand without limit; GPX never needs one.
  if (/<!DOCTYPE/i.test(text)) throw new ImportFileError("This GPX file has a document type declaration, which isn't allowed. Export it again and try once more.");
  const doc = new DOMParser().parseFromString(text.replace(/^\uFEFF/, ""), "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new ImportFileError("This GPX file is damaged or incomplete. Export it again and try once more.");
  const root = doc.documentElement;
  if (root.localName !== "gpx") throw new ImportFileError("This isn't a GPX file.");

  const out: Gpx = { entries: [], counts: { planned: 0, recorded: 0, unknown: 0, skipped: 0, badPoints: 0 }, warnings: [] };
  const { counts } = out;
  const source = linkOf(children(root, "metadata").next().value);
  const points = (el: Element, tag: string) => {
    const seg: GeoPoint[] = [];
    for (const c of children(el, tag)) {
      const p = readPoint(c);
      if (p) seg.push(p);
      else counts.badPoints++;
    }
    return seg;
  };
  const add = (el: Element, raw: GeoPoint[][], route: boolean) => {
    const segments = raw.filter((s) => s.length > 1);
    if (!segments.length) {
      counts.skipped++;
      return;
    }
    // One stamp repeated on every point is when a plan was exported, not a recording.
    const times = new Set(route ? [] : segments.flatMap((s) => s.map((p) => p.time)).filter((t) => t != null));
    const kind = route ? "planned" : times.size > 1 ? "recorded" : "unknown";
    counts[kind]++;
    out.entries.push({
      identity: gpsIdentity(kind, segments),
      kind,
      name: childText(el, "name") || null,
      region: null,
      difficulty: null,
      ...measure(segments),
      completed: kind === "recorded" ? true : kind === "planned" ? false : null,
      date: kind === "recorded" ? dayOf(segments) : null,
      segments,
      url: linkOf(el) ?? source,
    });
  };
  for (const rte of children(root, "rte")) add(rte, [points(rte, "rtept")], true);
  for (const trk of children(root, "trk")) add(trk, [...children(trk, "trkseg")].map((s) => points(s, "trkpt")), false);

  const { warnings } = out;
  const flat = out.entries.filter((e) => e.gainM == null).length;
  if (!out.entries.length && !counts.skipped) warnings.push("This file has no tracks or routes.");
  if (counts.skipped) warnings.push(`${plural(counts.skipped, "track or route", "tracks or routes")} had fewer than two usable points and ${counts.skipped === 1 ? "was" : "were"} skipped.`);
  if (counts.badPoints) warnings.push(`${plural(counts.badPoints, "point")} had no valid position and ${counts.badPoints === 1 ? "was" : "were"} ignored.`);
  if (counts.unknown) warnings.push(`${plural(counts.unknown, "track has", "tracks have")} no timestamps, so ${counts.unknown === 1 ? "it" : "they"} may be planned or recorded.`);
  if (flat) warnings.push(`${plural(flat, "track or route has", "tracks or routes have")} too little elevation data for a gain.`);
  return out;
}

/**
 * `parseGpx`, with each identity digested. The choices you make are kept on this device under
 * identities, and those hold the whole route and its times.
 */
export async function readGpx(text: string): Promise<Gpx> {
  const gpx = parseGpx(text);
  // Without Web Crypto nothing is kept either (`newSecret`), so the identity never leaves memory.
  if (typeof crypto === "undefined" || !crypto.subtle) return gpx;
  const enc = new TextEncoder();
  const digest = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s))), (b) => b.toString(16).padStart(2, "0")).join("");
  return { ...gpx, entries: await Promise.all(gpx.entries.map(async (e) => ({ ...e, identity: `gps:${await digest(e.identity)}` }))) };
}
