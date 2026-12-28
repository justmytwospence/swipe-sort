// Restaurant venues: rows from several saved lists and dining histories become one entry per place,
// not per visit. Runs in the browser. Addresses, place links and visit dates are only used to match;
// an entry's name, subtitle and facets never carry them. Ratings are accepted and ignored.

import { IMPORT_MAX_TEXT } from "./import";

export type Visited = "yes" | "no" | "unknown";

/** One row of one list, as mapped from a file. */
export type VenueRow = {
  name: string;
  address?: string;
  neighborhood?: string;
  city?: string;
  cuisine?: string;
  /** A place ID, or a maps link that may carry one. */
  place?: string;
  list?: string;
  visited?: string;
  visitDate?: string;
  rating?: string;
};

export type VenueEntry = {
  /** Matches the same venue on re-import. Holds private values: never send or publish it. */
  identity: string;
  name: string;
  subtitle: string | null;
  facets: { city: string | null; lists: string[]; cuisine: string[]; visited: Visited };
};

export type AmbiguousReason = "missing-address" | "similar-address" | "same-address";

export type VenueMerge = {
  entries: VenueEntry[];
  /** Same-named entries kept apart that may be one venue, by identity. */
  ambiguous: { pair: [string, string]; reason: AmbiguousReason }[];
  /** Identities of entries whose cards would look identical. */
  needsLabel: string[][];
  counts: { rows: number; entries: number; merged: number; skipped: number; ambiguous: number };
  warnings: string[];
  /** Local only: what `applyVenueMerges` rebuilds from, `groups` parallel to `entries`. */
  local: { groups: Row[][]; rows: number; tally: Tally };
};

/** A cleaned row. */
type Row = {
  name: string;
  nameKey: string;
  addressKey: string;
  neighborhood: string;
  city: string;
  cuisine: string;
  ids: [kind: string, value: string][];
  list: string;
  visited: Visited;
  dated: boolean;
};

const TALLY = {
  noName: (n: number) => `Rows skipped for having no name: ${n}.`,
  privateName: (n: number) => `Rows skipped because the name was an address, link or coordinates: ${n}.`,
  privateField: (n: number) => `Neighborhoods, cities or cuisines left out because they held an address, link or coordinates: ${n}.`,
  shortened: (n: number) => `Values shortened to ${IMPORT_MAX_TEXT} characters: ${n}.`,
  visited: (n: number) => `Visited values not understood, counted as unknown: ${n}.`,
  visitDate: (n: number) => `Visit dates not understood and ignored: ${n}.`,
  place: (n: number) => `Place IDs or maps links with no usable ID, not used for matching: ${n}.`,
};
type Tally = Partial<Record<keyof typeof TALLY, number>>;

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Case, Latin accents, punctuation and spacing don't distinguish two values. */
function fold(s: string): string {
  const out = s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
  return out || s.trim().toLowerCase();
}

const STREET: Record<string, string> = { street: "st", avenue: "ave", boulevard: "blvd", road: "rd", drive: "dr" };
const STREET_WORDS = new Set(Object.values(STREET));
const addressKey = (s: string) =>
  fold(s)
    .split(" ")
    .map((w) => STREET[w] ?? w)
    .join(" ");

/** One address contains the other, or both have the same street number and a word of the street. */
function similarAddress(a: string, b: string): boolean {
  const x = new Set(a.split(" "));
  const y = new Set(b.split(" "));
  const shared = [...x].filter((w) => y.has(w));
  if (shared.length === Math.min(x.size, y.size)) return true;
  const number = (words: Iterable<string>) => [...words].find((w) => /^\d+$/.test(w));
  const n = number(x);
  return n != null && n === number(y) && shared.some((w) => !/^\d+$/.test(w) && !STREET_WORDS.has(w));
}

const LINK = /https?:\/\/|www\.|geo:|[\w-]\.[a-z]{2,}\/\S/i;
const COORDINATES = /-?\d{1,3}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}|\d\s*°\s*(\d+\s*['′]|[NSEW]\b)/;

/** A value that would publish a location: a link, coordinates, or the row's own street address. */
function revealing(value: string, address: string): boolean {
  if (LINK.test(value) || COORDINATES.test(value)) return true;
  if (!/\d/.test(address)) return false;
  const v = addressKey(value);
  const a = addressKey(address);
  // A dropped pin is often named by the start of its address ("12 Main St").
  return v === a || (/^\d+ /.test(v) && a.startsWith(`${v} `));
}

/** The place IDs in a cell, by kind: only IDs of one kind can agree or conflict. */
function placeIds(raw: string): Row["ids"] {
  const s = raw.trim();
  const id = (v: string): Row["ids"] => (/^[\w.:-]+$/.test(v) && (v.length >= 16 || (v.length >= 4 && /\d/.test(v))) ? [["id", v]] : []);
  if (!/^(https?:\/\/|www\.)/i.test(s)) return id(s);
  let url: URL;
  try {
    url = new URL(/^www\./i.test(s) ? `https://${s}` : s);
  } catch {
    return [];
  }
  if (!/(^|\.)maps\./.test(url.hostname) && !url.pathname.startsWith("/maps")) return [];
  const q = url.searchParams;
  const named = q.get("place_id") ?? q.get("query_place_id") ?? q.get("placeid") ?? /^place_id:(.+)$/.exec(q.get("q") ?? "")?.[1];
  const ids = named ? id(named) : [];
  const cid = q.get("cid");
  if (cid && /^\d+$/.test(cid)) ids.push(["cid", cid]);
  const feature = /0x[0-9a-f]+:0x[0-9a-f]+/i.exec(q.get("ftid") ?? /!1s([^!/]+)/.exec(url.pathname)?.[1] ?? "")?.[0];
  if (feature) ids.push(["ftid", feature.toLowerCase()]);
  return ids;
}

function visitedValue(s: string): Visited | null {
  const v = fold(s);
  if (!s.trim()) return "unknown";
  if (["yes", "y", "true", "1", "x", "visited", "been"].includes(v) || s.trim() === "✓") return "yes";
  if (["no", "n", "false", "0", "not visited", "not yet", "want to go"].includes(v)) return "no";
  return v === "unknown" ? "unknown" : null;
}

const clip = (s: string) => s.slice(0, IMPORT_MAX_TEXT).replace(/[\ud800-\udbff]$/, "").trim();

const count = (tally: Tally, key: keyof Tally) => void (tally[key] = (tally[key] ?? 0) + 1);

function clean(input: VenueRow, tally: Tally): Row | null {
  const text = (v: string | undefined) => (v ?? "").replace(/\s+/g, " ").trim();
  const address = text(input.address);
  const short = (v: string) => {
    if (v.length <= IMPORT_MAX_TEXT) return v;
    count(tally, "shortened");
    return clip(v);
  };
  const shown = (v: string | undefined) => {
    const s = text(v);
    if (!s || !revealing(s, address)) return short(s);
    count(tally, "privateField");
    return "";
  };
  const name = text(input.name);
  if (!name || revealing(name, address)) {
    count(tally, name ? "privateName" : "noName");
    return null;
  }
  const place = text(input.place);
  const ids = place ? placeIds(place) : [];
  if (place && !ids.length) count(tally, "place");
  const flag = visitedValue(text(input.visited));
  if (flag == null) count(tally, "visited");
  const date = text(input.visitDate);
  const dated = /\d/.test(date);
  if (date && !dated) count(tally, "visitDate");
  return {
    name: short(name),
    nameKey: fold(name),
    addressKey: address ? addressKey(address) : "",
    neighborhood: shown(input.neighborhood),
    city: shown(input.city),
    cuisine: shown(input.cuisine),
    ids,
    list: text(input.list),
    visited: dated ? "yes" : (flag ?? "unknown"),
    dated,
  };
}

// ---------------------------------------------------------------------------
// Grouping

type Group = { rows: Row[]; ids: Map<string, string>; cities: Set<string> };

const groupOf = (rows: Row[]): Group => ({ rows, ids: new Map(rows.flatMap((r) => r.ids)), cities: new Set(rows.flatMap((r) => (r.city ? [fold(r.city)] : []))) });
const conflicting = (a: Group, b: Group) => [...a.ids].some(([kind, v]) => b.ids.has(kind) && b.ids.get(kind) !== v);
const otherCity = (a: Group, b: Group) => a.cities.size > 0 && b.cities.size > 0 && ![...a.cities].some((c) => b.cities.has(c));
const compatible = (a: Group, b: Group) => !conflicting(a, b) && !otherCity(a, b);

/** Rows as sets that only grow by joining. */
function partition(groups: Row[][]) {
  const of = new Map<Row, Group>();
  for (const rows of groups) {
    const g = groupOf([...rows]);
    for (const r of rows) of.set(r, g);
  }
  const join = (a: Group, b: Group): Group => {
    if (a === b) return a;
    if (a.rows.length < b.rows.length) [a, b] = [b, a];
    for (const r of b.rows) {
      a.rows.push(r);
      of.set(r, a);
    }
    for (const [kind, v] of b.ids) a.ids.set(kind, v);
    for (const c of b.cities) a.cities.add(c);
    return a;
  };
  return { get: (r: Row) => of.get(r)!, join, all: () => [...new Set(of.values())].map((g) => g.rows) };
}

function bucket(rows: Row[], key: (r: Row) => string | null): Row[][] {
  const out = new Map<string, Row[]>();
  for (const r of rows) {
    const k = key(r);
    if (k == null) continue;
    const list = out.get(k);
    if (list) list.push(r);
    else out.set(k, [r]);
  }
  return [...out.values()];
}

/** Place ID first, then name and address, then dated repeat visits that have neither. */
function match(rows: Row[]): Row[][] {
  const sets = partition(rows.map((r) => [r]));
  const byId = new Map<string, Row[]>();
  for (const r of rows) {
    for (const id of r.ids) {
      const key = id.join(":");
      const seen = byId.get(key) ?? [];
      const to = seen.find((o) => !conflicting(sets.get(o), sets.get(r)));
      if (to) sets.join(sets.get(to), sets.get(r));
      seen.push(r);
      byId.set(key, seen);
    }
  }

  for (const same of bucket(rows, (r) => (r.addressKey ? JSON.stringify([r.nameKey, r.addressKey]) : null))) {
    const found = [...new Set(same.map(sets.get))];
    const identified: Group[] = [];
    for (const g of found.filter((g) => g.ids.size)) {
      const i = identified.findIndex((o) => compatible(o, g));
      if (i < 0) identified.push(g);
      else identified[i] = sets.join(identified[i], g);
    }
    const bare = found.filter((g) => !g.ids.size);
    const cities = new Set(bare.flatMap((g) => [...g.cities]));
    const merged = new Map<string, Group>();
    for (const g of bare) {
      const city = cities.size > 1 ? ([...g.cities][0] ?? "") : "";
      const to = merged.get(city);
      merged.set(city, to ? sets.join(to, g) : g);
    }
    // A row that could be either of two identified places joins neither.
    for (let g of merged.values()) {
      const to = identified.filter((o) => compatible(o, g));
      if (to.length !== 1) continue;
      g = sets.join(to[0], g);
      identified[identified.indexOf(to[0])] = g;
    }
  }

  const visit = (r: Row) => (r.dated && !r.addressKey && !r.ids.length ? JSON.stringify([r.nameKey, fold(r.city), fold(r.neighborhood), fold(r.list)]) : null);
  for (const same of bucket(rows, visit)) for (const r of same) sets.join(sets.get(same[0]), sets.get(r));
  return sets.all();
}

// ---------------------------------------------------------------------------
// Entries

/** Distinct non-empty values, most frequent first; spellings that fold together count as one. */
function ranked(values: string[]): string[] {
  const seen = new Map<string, { value: string; n: number }>();
  for (const value of values.filter(Boolean).sort(compare)) {
    const k = fold(value);
    const hit = seen.get(k);
    if (hit) hit.n++;
    else seen.set(k, { value, n: 1 });
  }
  return [...seen.values()].sort((a, b) => b.n - a.n || compare(a.value, b.value)).map((v) => v.value);
}

function identityOf(rows: Row[]): string {
  for (const kind of ["id", "cid", "ftid"]) {
    const found = rows.flatMap((r) => r.ids.filter((i) => i[0] === kind).map((i) => i[1])).sort(compare);
    if (found.length) return JSON.stringify([kind, found[0]]);
  }
  const at = rows.filter((r) => r.addressKey).map((r) => JSON.stringify(["address", r.nameKey, r.addressKey]));
  if (at.length) return at.sort(compare)[0];
  return rows.map((r) => JSON.stringify(["name", r.nameKey, fold(r.city), fold(r.neighborhood), fold(r.list)])).sort(compare)[0];
}

const rowKey = (r: Row) => JSON.stringify([r.nameKey, r.addressKey, fold(r.city), r.ids, r.list, r.neighborhood, r.cuisine, r.name, r.city, r.visited, r.dated]);

/** The non-empty parts, without repeating one ("Chinatown · Chinatown"). */
function subtitleOf(...parts: (string | null | undefined)[]): string | null {
  const kept = parts.filter((p, i): p is string => !!p && parts.findIndex((o) => !!o && fold(o) === fold(p)) === i);
  return kept.length ? clip(kept.join(" · ")) : null;
}

type Built = { entry: VenueEntry; rows: Row[]; group: Group; neighborhood: string };

function build(rows: Row[]): Built {
  rows = [...rows].sort((a, b) => compare(rowKey(a), rowKey(b)));
  const entry: VenueEntry = {
    identity: identityOf(rows),
    name: ranked(rows.map((r) => r.name))[0],
    subtitle: null,
    facets: {
      city: ranked(rows.map((r) => r.city))[0] ?? null,
      lists: ranked(rows.map((r) => r.list)).sort(compare),
      cuisine: ranked(rows.map((r) => r.cuisine)),
      visited: rows.some((r) => r.visited === "yes") ? "yes" : rows.some((r) => r.visited === "no") ? "no" : "unknown",
    },
  };
  return { entry, rows, group: groupOf(rows), neighborhood: ranked(rows.map((r) => r.neighborhood))[0] ?? "" };
}

const addresses = (b: Built) => [...new Set(b.rows.flatMap((r) => (r.addressKey ? [r.addressKey] : [])))];

/** Why two same-named entries may be one venue, or null when they are clearly two. */
function ambiguity(a: Built, b: Built): AmbiguousReason | null {
  if (!compatible(a.group, b.group)) return null;
  const x = addresses(a);
  const y = addresses(b);
  if (!x.length || !y.length) return "missing-address";
  if (x.some((p) => y.includes(p))) return "same-address";
  return x.some((p) => y.some((q) => similarAddress(p, q))) ? "similar-address" : null;
}

/** Entries, subtitles and review lists for a grouping, in an order independent of the input's. */
function finish(groups: Row[][], rows: number, tally: Tally, notes: string[]): VenueMerge {
  const built = groups.map(build);

  // Clashing identities (one address in two cities, say) take the city, then a number.
  const times = new Map<string, number>();
  for (const b of built) times.set(b.entry.identity, (times.get(b.entry.identity) ?? 0) + 1);
  const order = new Map(built.map((b) => [b, JSON.stringify([fold(b.entry.name), fold(b.entry.facets.city ?? ""), b.entry.identity, rowKey(b.rows[0]), b.rows.length])]));
  built.sort((a, b) => compare(order.get(a)!, order.get(b)!));
  const used = new Set<string>();
  for (const { entry } of built) {
    const base = times.get(entry.identity)! > 1 ? JSON.stringify([entry.identity, fold(entry.facets.city ?? "")]) : entry.identity;
    let identity = base;
    for (let n = 2; used.has(identity); n++) identity = `${base}#${n}`;
    used.add(identity);
    entry.identity = identity;
  }

  const named = (b: Built) => fold(b.entry.name);
  const plain = (b: Built) => subtitleOf(b.neighborhood, b.entry.facets.cuisine[0]);
  const alike = new Map<string, number>();
  const plainKey = (b: Built) => JSON.stringify([named(b), fold(plain(b) ?? "")]);
  for (const b of built) alike.set(plainKey(b), (alike.get(plainKey(b)) ?? 0) + 1);
  const cards = new Map<string, string[]>();
  for (const b of built) {
    b.entry.subtitle = alike.get(plainKey(b))! > 1 ? subtitleOf(b.neighborhood, b.entry.facets.cuisine[0], b.entry.facets.city) : plain(b);
    const card = JSON.stringify([named(b), fold(b.entry.subtitle ?? "")]);
    cards.set(card, [...(cards.get(card) ?? []), b.entry.identity]);
  }

  const nameKeys = built.map((b) => [...new Set(b.rows.map((r) => r.nameKey))]);
  const byName = new Map<string, number[]>();
  nameKeys.forEach((keys, i) => keys.forEach((k) => byName.set(k, [...(byName.get(k) ?? []), i])));
  const ambiguous: VenueMerge["ambiguous"] = [];
  let apart = 0;
  built.forEach((a, i) => {
    const others = new Set(nameKeys[i].flatMap((k) => byName.get(k)!.filter((j) => j > i)));
    for (const b of [...others].sort((x, y) => x - y).map((j) => built[j])) {
      const reason = ambiguity(a, b);
      if (reason) ambiguous.push({ pair: [a.entry.identity, b.entry.identity], reason });
      else if (conflicting(a.group, b.group) && !otherCity(a.group, b.group) && addresses(a).some((p) => addresses(b).includes(p))) apart++;
    }
  });

  const skipped = (tally.noName ?? 0) + (tally.privateName ?? 0);
  const warnings = (Object.keys(TALLY) as (keyof Tally)[]).flatMap((k) => (tally[k] ? [TALLY[k](tally[k]!)] : []));
  if (apart) warnings.push(`Same name and address but different place IDs, kept separate: ${apart}.`);
  return {
    entries: built.map((b) => b.entry),
    ambiguous,
    needsLabel: [...cards.values()].filter((ids) => ids.length > 1),
    counts: { rows, entries: built.length, merged: rows - skipped - built.length, skipped, ambiguous: ambiguous.length },
    warnings: [...warnings, ...notes],
    local: { groups: built.map((b) => b.rows), rows, tally },
  };
}

/** One entry per venue across every list's rows. */
export function mergeVenues(input: VenueRow[]): VenueMerge {
  const tally: Tally = {};
  const rows = input.flatMap((r) => clean(r, tally) ?? []).sort((a, b) => compare(rowKey(a), rowKey(b)));
  return finish(match(rows), input.length, tally, []);
}

/**
 * Join the entries the user says are the same venue. Pass every confirmed pair at once, by the
 * identities `mergeVenues` returned, so they can be kept and replayed after a re-import. Entries
 * with conflicting place IDs stay apart.
 */
export function applyVenueMerges(result: VenueMerge, confirmedPairs: [string, string][]): VenueMerge {
  const { groups, rows, tally } = result.local;
  const sets = partition(groups);
  const first = new Map(result.entries.map((e, i) => [e.identity, groups[i][0]]));
  let unknown = 0;
  let refused = 0;
  const ordered = confirmedPairs.map((p) => [...p].sort(compare)).sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b)));
  for (const [x, y] of ordered) {
    const a = first.get(x);
    const b = first.get(y);
    if (!a || !b) unknown++;
    else if (conflicting(sets.get(a), sets.get(b))) refused++;
    else sets.join(sets.get(a), sets.get(b));
  }
  const notes: string[] = [];
  if (unknown) notes.push(`Confirmed merges naming an entry that is no longer there: ${unknown}.`);
  if (refused) notes.push(`Confirmed merges not made because the place IDs differ: ${refused}.`);
  return finish(sets.all(), rows, tally, notes);
}
