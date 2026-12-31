// Plays of tracks, from Last.fm or a file, into tracks, albums and artists. Pure: no network and no
// database, so the browser can use it too.
//
// Something is identified by its MusicBrainz id when the play carries one, and otherwise by its artist
// and title (and album, for a track) with only typography evened out: "Creep", "Creep (Live)" and
// "Creep - Remastered" stay three tracks. The same thing often arrives both ways. Those are never merged,
// only marked, because a title can't tell a cover or another take from the original.

import type { sources } from "./registry-data";
import type { MediaDataInput } from "./media";

export type MusicUnit = (typeof sources.lastfm.units)[number];

/** What a Last.fm username may look like. */
export const LASTFM_USERNAME = /^[A-Za-z0-9_-]{2,15}$/;

type Named = { name: string; mbid: string | null };
export type Scrobble = { /** Unix seconds. */ at: number; artist: Named; album: Named | null; track: Named };
/** A play, or several of one thing added up: how many, and since when. A record collection names no tracks. */
export type Listen = Omit<Scrobble, "track"> & { track: Named | null; plays?: number; first?: number; image?: string };

const MBID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Text the database takes: no control characters and no half of a surrogate pair, even at the cut. */
const text = (v: unknown): string => (typeof v === "string" ? v.slice(0, 500).replace(/[\p{Cc}\p{Cs}\s]+/gu, " ").trim() : "");
const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

export function named(name: unknown, mbid: unknown): Named | null {
  const n = text(name);
  const id = typeof mbid === "string" ? mbid.trim().toLowerCase() : "";
  return n ? { name: n, mbid: MBID.test(id) ? id : null } : null;
}

/** One row of `user.getRecentTracks`. Null for the track playing now, which has no time yet, and for a row without a name. */
export function readScrobble(row: unknown): Scrobble | null {
  const r = record(row);
  const at = Number(record(r.date).uts);
  if (record(r["@attr"]).nowplaying === "true" || !Number.isSafeInteger(at) || at <= 0) return null;
  const [a, b] = [record(r.artist), record(r.album)];
  const artist = named(a["#text"] ?? a.name, a.mbid);
  const track = named(r.name, r.mbid);
  return artist && track ? { at, artist, album: named(b["#text"], b.mbid), track } : null;
}

/** A name with case, width, spacing and kinds of quotes and dashes evened out, and nothing else. */
export const fold = (s: string) =>
  s
    .replace(/[‘’ʼ`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

// A name never contains a line break (`text`), so the parts can't run together.
const identity = (mbid: string | null, ...names: string[]) => (mbid ? `mbid:${mbid}` : `name:${names.map(fold).join("\n")}`);

/** The same play again, whatever ids or album Last.fm has attached to it since. */
export const playIdentity = (s: Scrobble) => `${fold(s.artist.name)}\n${fold(s.track.name)}`;

/** A positive 53-bit hash (cyrb53): the integer id rules use for an artist, the same on every sync. */
export function stableId(s: string): number {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return 4294967296 * (2097151 & b) + (a >>> 0);
}

/** One artist, album or track with everything played of it so far. */
export type Tally = {
  unit: MusicUnit;
  /** Its identity, as text; hash it before storing it. */
  key: string;
  /** Identified by a MusicBrainz id. */
  mbid: boolean;
  name: string;
  artist: string;
  artistId: number;
  album: string | null;
  plays: number;
  /** Unix seconds. */
  first: number;
  last: number;
  /** A cover, where the plays came with one. */
  image?: string;
};

/** Plays added up per artist, album and track. Names are those of the latest play. */
export function tally(listens: readonly Listen[]): Tally[] {
  const out = new Map<string, Tally>();
  for (const { at, artist, album, track, plays = 1, first = at, image } of listens) {
    const artistKey = identity(artist.mbid, artist.name);
    const shared = { artist: artist.name, artistId: stableId(artistKey), plays, first, last: at, image };
    const add = (t: Tally) => {
      const id = `${t.unit}\n${t.key}`;
      const cur = out.get(id);
      const [now, old] = cur && at < cur.last ? [cur, t] : [t, cur];
      out.set(id, old ? { ...now, plays: now.plays + old.plays, first: Math.min(now.first, old.first), image: now.image ?? old.image } : t);
    };
    // Beside an album or a track, the picture is of the record.
    add({ ...shared, unit: "artist", key: artistKey, mbid: !!artist.mbid, name: artist.name, album: null, image: album || track ? undefined : image });
    if (album) add({ ...shared, unit: "album", key: identity(album.mbid, artist.name, album.name), mbid: !!album.mbid, name: album.name, album: null });
    if (track) add({ ...shared, unit: "track", key: identity(track.mbid, artist.name, track.name, album?.name ?? ""), mbid: !!track.mbid, name: track.name, album: album?.name ?? null });
  }
  return [...out.values()];
}

/** The ones that read the same as another while only one of the two has a MusicBrainz id. */
export function ambiguous(tallies: readonly Tally[]): Set<Tally> {
  const alike = new Map<string, Tally[]>();
  for (const t of tallies) {
    const look = [t.unit, fold(t.artist), fold(t.name)].join("\n");
    alike.set(look, [...(alike.get(look) ?? []), t]);
  }
  // A track with no album may be the one on any album; on two different albums they aren't alike.
  const same = (a: string | null, b: string | null) => !a || !b || fold(a) === fold(b);
  const out = new Set<Tally>();
  for (const group of alike.values()) {
    const named = group.filter((t) => !t.mbid);
    for (const t of group) if (t.mbid) for (const n of named) if (same(t.album, n.album)) out.add(t).add(n);
  }
  return out;
}

export const AMBIGUOUS = "Possible duplicate";

const iso = (at: number) => new Date(at * 1000).toISOString();

/** Library rows, per unit. An artist is keyed by the id its albums and tracks refer to it by. */
export function musicMedia(tallies: readonly Tally[]): Record<MusicUnit, { externalKey: string; data: MediaDataInput }[]> {
  const out: ReturnType<typeof musicMedia> = { artist: [], album: [], track: [] };
  const unsure = ambiguous(tallies);
  for (const t of tallies) {
    // The mark comes before the album: a comparison only has room for two lines.
    const lines = [t.unit === "artist" ? null : t.artist, unsure.has(t) ? AMBIGUOUS : null, t.album];
    out[t.unit].push({
      externalKey: t.unit === "artist" ? String(t.artistId) : t.key,
      data: {
        title: t.name,
        subtitle: lines.filter((l): l is string => !!l),
        plays: t.plays,
        firstWatched: iso(t.first),
        lastWatched: iso(t.last),
        show: { id: t.artistId, name: t.artist },
      },
    });
  }
  return out;
}
