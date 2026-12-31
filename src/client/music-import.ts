"use client";
// Listening histories, browser side: Spotify's own files and spreadsheets, down to what was played how
// often. Nothing here leaves the browser.

import { importImageUrl } from "@/domain/import";
import { fold, named, type Listen } from "@/domain/music";
import { ImportFileError, type Sheet } from "./import";
import { dateReader, detectColumns, records, type Columns } from "./tasting-import";

const MAX_JSON_BYTES = 50 * 1024 * 1024;
/** Shorter than this and Spotify itself doesn't count it as a play. */
const MIN_MS = 30_000;

/** `at` is in Unix seconds, 0 when not known. */
export type Play = { at: number; artist: string; album: string; track: string; plays: number; ids?: (string | undefined)[]; image?: string };
export type History = {
  plays: Play[];
  /** Its rows are totals, not one play each. */
  totals: boolean;
  /** Rows left out: not music, too short to count, or without an artist. */
  others: number;
  short: number;
  unnamed: number;
  /** Times and image links that couldn't be read. */
  undated: number;
  badImages: number;
};

const history = (h: Partial<History>): History => ({ plays: [], totals: false, others: 0, short: 0, unnamed: 0, undated: 0, badImages: 0, ...h });
const seconds = (ms: number) => (ms > 0 && ms < 2 ** 33 * 1000 ? Math.floor(ms / 1000) : 0);
const string = (v: unknown) => (typeof v === "string" ? v.trim() : "");

// ---------------------------------------------------------------------------
// Spotify

type Row = Record<string, unknown>;
const isStream = (r: unknown): r is Row => !!r && typeof r === "object" && (("ts" in r && "ms_played" in r) || ("endTime" in r && "msPlayed" in r));

/** A streaming history as Spotify sends it, extended or not. Only the names and the time are kept of it. */
export async function readSpotify(file: File): Promise<History> {
  if (file.size > MAX_JSON_BYTES) throw new ImportFileError("This file is larger than 50 MB. Spotify splits a long history into smaller files: choose those.");
  let json: unknown;
  try {
    json = JSON.parse((await file.text()).replace(/^\uFEFF/, ""));
  } catch {
    throw new ImportFileError("This .json file is damaged or incomplete. Unzip Spotify's download again and choose it from there.");
  }
  if (!Array.isArray(json) || !json.some(isStream)) throw new ImportFileError("This isn't a Spotify streaming history. In Spotify's download, choose the .json files whose names start with StreamingHistory or Streaming_History.");
  const out = history({});
  for (const r of json) {
    if (!isStream(r)) continue;
    const extended = "ts" in r;
    const artist = string(extended ? r.master_metadata_album_artist_name : r.artistName);
    const track = string(extended ? r.master_metadata_track_name : r.trackName);
    if (!artist || !track || r.episode_name) out.others++;
    else if (Number(extended ? r.ms_played : r.msPlayed) < MIN_MS) out.short++;
    else {
      // Both times are when the stream ended, in UTC; the short form leaves out the seconds.
      const at = seconds(Date.parse(extended ? string(r.ts) : `${string(r.endTime).replace(" ", "T")}Z`));
      if (!at) out.undated++;
      out.plays.push({ at, artist, track, album: extended ? string(r.master_metadata_album_album_name) : "", plays: 1 });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Sheets

const MUSIC = {
  artist: ["artist", "artistname", "albumartist", "artists", "band", "performer"],
  album: ["album", "albumname", "albumtitle", "release", "releasetitle"],
  track: ["track", "trackname", "tracktitle", "song", "songname", "songtitle", "title", "name"],
  playedAt: ["playedat", "datetime", "timestamp", "uts", "utctime", "listenedat", "endtime", "date", "time", "lastplayed", "dateplayed"],
  plays: ["plays", "playcount", "timesplayed", "scrobbles", "listens", "count"],
  artistId: ["artistmbid", "artistmusicbrainzid", "musicbrainzartistid"],
  albumId: ["albummbid", "releasembid", "albummusicbrainzid", "musicbrainzalbumid", "musicbrainzreleaseid"],
  trackId: ["trackmbid", "recordingmbid", "trackmusicbrainzid", "musicbrainztrackid", "musicbrainzrecordingid"],
};
export type MusicColumns = Columns<keyof typeof MUSIC | "image">;

/** A column of images is never taken for covers by its name: those would be sent. */
export const detectMusicColumns = (headers: string[]): MusicColumns => ({ ...detectColumns(headers, MUSIC), image: null });

const CLOCK = /[T ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(am|pm)?.*$/i;

/** Dates and times as Unix seconds, taken as UTC unless they say otherwise; 0 for what can't be read. */
function timeReader(values: (string | undefined)[]) {
  const date = dateReader(values);
  return (v: string | undefined): number => {
    if (!v) return 0;
    if (/^\d{9,10}$|^\d{12,13}$/.test(v)) return seconds(Number(v) * (v.length > 10 ? 1 : 1000));
    if (/^\d{4}-\d\d-\d\d[T ]\d.*(Z|[+-]\d\d:?\d\d)$/i.test(v)) return seconds(Date.parse(v.replace(" ", "T")));
    const day = date(v.replace(CLOCK, ""));
    if (!day) return 0;
    const [, h, m, s, half] = CLOCK.exec(v) ?? [];
    const hour = half ? (Number(h) % 12) + (/pm/i.test(half) ? 12 : 0) : Number(h ?? 0);
    return seconds(Date.parse(day) + ((hour * 60 + Number(m ?? 0)) * 60 + Number(s ?? 0)) * 1000);
  };
}

export function musicFromSheet(sheet: Sheet, header: boolean, mapping: MusicColumns): History {
  const data = records(sheet, header, mapping);
  const time = timeReader(data.map((r) => r.at("playedAt")));
  const out = history({ totals: mapping.plays != null });
  for (const { at } of data) {
    const artist = at("artist");
    if (!artist) {
      out.unnamed++;
      continue;
    }
    const [when, link] = [at("playedAt"), at("image")];
    const played = time(when);
    if (when && !played) out.undated++;
    const image = importImageUrl(link) ?? undefined;
    if (link && !image) out.badImages++;
    const count = Number(at("plays")?.replace(/[\s,](?=\d{3}\b)/g, "") ?? 0);
    out.plays.push({ at: played, artist, album: at("album") ?? "", track: at("track") ?? "", plays: !out.totals ? 1 : Number.isSafeInteger(count) && count > 0 ? count : 0, ids: [at("artistId"), at("albumId"), at("trackId")], image });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Adding up

/** Everything with the same names. `stream` and `total` number what makes two of its rows the same play. */
type Group = { listen: Listen & { plays: number; first: number }; stream: number; total: number; used: boolean };

/** Room for the time beside a number, in one integer. */
const TIMES = 2 ** 33;

/**
 * The plays of several files, added up by name. Files overlap: a play is the same one in another when its
 * time, artist and track are, so each file only adds what goes past what the others had. That keeps
 * repeats within a file. Totals have no such time; of two for one thing the larger counts.
 */
export function addUp(files: History[]): { listens: Listen[]; plays: number; repeated: number } {
  const groups = new Map<string, Group | null>();
  const numbers = new Map<string, number>();
  const number = (s: string) => numbers.get(s) ?? (numbers.set(s, numbers.size), numbers.size - 1);
  const groupOf = (p: Play): Group | null => {
    const raw = `${p.artist}\n${p.album}\n${p.track}\n${p.ids ?? ""}`;
    const known = groups.get(raw);
    if (known !== undefined) return known;
    const [artist, album, track] = [p.artist, p.album, p.track].map((n, i) => named(n, p.ids?.[i]));
    const [a, b, t] = [artist, album, track].map((n) => fold(n?.name ?? ""));
    const group = artist && { listen: { at: 0, artist, album, track, plays: 0, first: Infinity }, stream: number(`${a}\n${t}\n${t ? "" : b}`), total: number(`total\n${a}\n${t}\n${b}`), used: false };
    groups.set(raw, group);
    return group;
  };
  // Some files give times to the minute only. They go last, and are compared by the minute.
  const coarse = (h: History) => h.plays.every((p) => p.at % 60 === 0);
  const order = files.map((h) => ({ ...h, exact: !h.totals && !coarse(h) })).sort((a, b) => Number(b.exact) - Number(a.exact));
  const bySecond = new Map<number, number>();
  const byMinute = new Map<number, number>();
  const sum = { plays: 0, repeated: 0 };
  for (const { plays, totals, exact } of order) {
    const counted = exact ? bySecond : byMinute;
    const seen = new Map<number, number>();
    for (const p of plays) {
      const g = groupOf(p);
      if (!g) continue;
      const minute = totals ? g.total * TIMES : g.stream * TIMES + p.at - (p.at % 60);
      const key = exact ? g.stream * TIMES + p.at : minute;
      const now = (seen.get(key) ?? 0) + p.plays;
      seen.set(key, now);
      const fresh = Math.max(0, now - (counted.get(key) ?? 0));
      sum.repeated += p.plays - fresh;
      if (!fresh && !totals) continue;
      if (fresh) counted.set(key, now);
      if (exact) byMinute.set(minute, (byMinute.get(minute) ?? 0) + fresh);
      sum.plays += fresh;
      g.used = true;
      const { listen } = g;
      listen.plays += fresh;
      listen.at = Math.max(listen.at, p.at);
      // The date beside a total is the last play's: when the first was isn't known.
      if (p.at && !(totals && p.plays > 1)) listen.first = Math.min(listen.first, p.at);
      listen.image = p.image ?? listen.image;
    }
  }
  return { listens: [...groups.values()].flatMap((g) => (g?.used ? [g.listen] : [])), ...sum };
}
