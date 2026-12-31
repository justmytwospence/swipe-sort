import { IMPORT_MAX_TEXT } from "@/domain/import";
import { ambiguous, fold, tally, type MusicUnit, type Tally } from "@/domain/music";
import type { ImportAdapter, ImportDocument, PreviewRow, Suggestion } from "../importAdapters";
import { addUp, detectMusicColumns, musicFromSheet, readSpotify, type History, type MusicColumns } from "../music-import";
import { readTastingFile } from "../tasting-import";
import { joined } from "./trails";

const UNITS: Record<MusicUnit, { one: string; many: string; label: string }> = {
  album: { one: "album", many: "albums", label: "Albums" },
  track: { one: "track", many: "tracks", label: "Tracks" },
  artist: { one: "artist", many: "artists", label: "Artists" },
};
const KINDS: MusicUnit[] = ["album", "track", "artist"];
const START = { all: "Everything", often: "Played 10+ times", year: "This year" };

type Alike = { unsure: Set<Tally>; suggestions: Suggestion[] };
type Read = { units: Record<MusicUnit, Tally[]>; artists: Map<number, string>; plays: number; notes: string[]; alike: Partial<Record<MusicUnit, Alike>> };
/** Adding up a long history is slow: once per set of files, not per choice. */
const cache = new WeakMap<ImportDocument[], Read>();

const identityOf = (t: Tally) => `${t.unit}:${t.key}`;
const count = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function readAll(docs: ImportDocument[]): Read {
  const known = cache.get(docs);
  if (known) return known;
  const files = docs.map((d) => (d.sheet ? musicFromSheet(d.sheet, d.header, d.mapping as MusicColumns) : (d.data as History)));
  const { listens, plays, repeated } = addUp(files);
  // By name: in the order they were played, the list itself would say when.
  const { compare } = new Intl.Collator();
  const all = tally(listens).sort((a, b) => compare(a.artist, b.artist) || compare(a.name, b.name) || compare(a.album ?? "", b.album ?? ""));
  const of = (unit: MusicUnit) => all.filter((t) => t.unit === unit);
  const sum = (k: "others" | "short" | "undated" | "unnamed" | "badImages") => files.reduce((n, f) => n + f[k], 0);
  const note = (n: number, one: string, many: string, rest: string) => (n ? [`${count(n, one, many)} ${rest}`] : []);
  const units = { artist: of("artist"), album: of("album"), track: of("track") };
  const read: Read = {
    units,
    artists: new Map(units.artist.map((t) => [t.artistId, t.name])),
    plays,
    notes: [
      ...note(sum("others"), "podcast, audiobook or other entry", "podcast, audiobook and other entries", "left out."),
      ...note(sum("short"), "stream", "streams", "under 30 seconds left out."),
      ...note(repeated, "play", "plays", "in more than one file, counted once."),
      ...note(sum("undated"), "date", "dates", "couldn't be read. Those plays count, but not as from any day."),
      ...note(sum("unnamed"), "row", "rows", "without an artist left out."),
      ...note(sum("badImages"), "image link", "image links", "left out: it has to be an https:// address."),
    ],
    alike: {},
  };
  cache.set(docs, read);
  return read;
}

/** Without accents, spaces and punctuation. "(Live)" and "- Remastered" stay, so those never look alike. */
const loose = (s: string) => fold(s).normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "") || fold(s);

/** The ones a title can't tell apart, such as one song on a single and on an album, most played first. */
function lookAlikes(list: Tally[]): Alike {
  const groups = new Map<string, Tally[]>();
  for (const t of list) {
    const look = t.unit === "artist" ? loose(t.name) : `${loose(t.artist)}\n${loose(t.name)}`;
    const group = groups.get(look);
    if (group) group.push(t);
    else groups.set(look, [t]);
  }
  const plays = (g: Tally[]) => g.reduce((n, t) => n + t.plays, 0);
  return {
    unsure: ambiguous(list),
    suggestions: [...groups.values()]
      .filter((g) => g.length > 1)
      .sort((a, b) => plays(b) - plays(a))
      .map((g) => {
        const forms = [...new Set(g.map((t) => (t.unit === "track" ? (t.album ?? "no album") : t.name)))];
        return {
          id: JSON.stringify(g.map(identityOf).sort()),
          label: g[0].unit === "artist" ? g[0].name : `${g[0].name} · ${g[0].artist}`,
          detail: `${g.length} look like the same ${UNITS[g[0].unit].one}${forms.length > 1 ? `${g[0].unit === "track" ? ", on " : ": "}${forms.slice(0, 4).join(", ")}${forms.length > 4 ? ` and ${forms.length - 4} more` : ""}` : ""}.`,
        };
      }),
  };
}

/** Joined ones as one item, with the names of the most played. */
function join(list: Tally[], merges: string[]): { identity: string; tally: Tally; alone: boolean }[] {
  const lead = new Map<string, string>();
  for (const group of joined(merges)) for (const m of group) if (!lead.has(m)) lead.set(m, group[0]);
  const out = new Map<string, { identity: string; tally: Tally; most: number; alone: boolean }>();
  for (const t of list) {
    const own = identityOf(t);
    const identity = lead.get(own) ?? own;
    const cur = out.get(identity);
    if (!cur) out.set(identity, { identity, tally: t, most: t.plays, alone: !lead.has(own) });
    else {
      const [main, other] = t.plays > cur.most ? [t, cur.tally] : [cur.tally, t];
      cur.tally = { ...main, plays: main.plays + other.plays, first: Math.min(main.first, other.first), last: Math.max(main.last, other.last), image: main.image ?? other.image };
      cur.most = Math.max(cur.most, t.plays);
    }
  }
  return [...out.values()];
}

const day = (at: number) => (at > 0 && Number.isFinite(at) ? new Date(at * 1000).toISOString().slice(0, 10) : null);
const fit = (s: string) => (s.length > IMPORT_MAX_TEXT ? `${s.slice(0, IMPORT_MAX_TEXT - 1).replace(/\p{Cs}$/u, "")}…` : s);

export const musicAdapter: ImportAdapter = {
  id: "music",
  label: "Music",
  hint: "The .json files of your Spotify streaming history, several at once, or a spreadsheet of plays or of a collection. Rank albums, tracks or artists. Your listening history stays on this device: what you played when, and how often, is never sent.",
  accept: ".json,.csv,.tsv,.xlsx,application/json,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  multiple: true,
  // Spotify's short form has only the last year.
  keepsMissing: true,
  fields: [
    { key: "artist", label: "Artist", required: true },
    { key: "album", label: "Album" },
    { key: "track", label: "Track" },
    { key: "playedAt", label: "Played at" },
    { key: "plays", label: "Times played" },
    { key: "image", label: "Cover image link" },
    { key: "artistId", label: "Artist MusicBrainz ID" },
    { key: "albumId", label: "Album MusicBrainz ID" },
    { key: "trackId", label: "Track MusicBrainz ID" },
  ],
  detect: (headers) => detectMusicColumns(headers),
  readDocument: async (file) => (/\.json$/i.test(file.name) ? readSpotify(file) : null),
  readSheet: readTastingFile,
  parse(docs, selection) {
    const { units, artists, plays, notes, alike } = readAll(docs);
    const kind = KINDS.find((k) => k === selection.choices.kind) ?? KINDS.find((k) => units[k].length) ?? "album";
    const start = selection.choices.start in START ? selection.choices.start : "all";
    const list = units[kind];
    const { unsure, suggestions } = (alike[kind] ??= lookAlikes(list));
    const year = String(new Date().getFullYear());
    const rows = join(list, selection.merges).flatMap(({ identity, tally: t, alone }): PreviewRow[] => {
      const last = day(t.last);
      if (start === "often" ? t.plays < 10 : start === "year" && !last?.startsWith(year)) return [];
      const subtitle = kind === "artist" ? null : fit([t.artist, t.album].filter(Boolean).join(" · "));
      return [
        {
          identity,
          name: fit(t.name),
          subtitle,
          ...(t.image ? { imageUrl: t.image } : {}),
          facets: { plays: t.plays, last, first: day(t.first), artist: artists.get(t.artistId) ?? t.artist },
          ...(alone && unsure.has(t) ? { flag: "Another one looks the same. Join them above, or leave one out." } : {}),
        },
      ];
    });
    const { one, many, label } = UNITS[kind];
    return {
      rows,
      choices: [
        { key: "kind", label: "Rank", value: kind, options: KINDS.map((k) => ({ value: k, label: `${UNITS[k].label} (${units[k].length.toLocaleString()})` })) },
        { key: "start", label: "Start with", value: start, options: Object.entries(START).map(([value, l]) => ({ value, label: l })) },
      ],
      filters: [
        ...(kind === "artist" ? [] : [{ facet: "artist", label: "Artist", kind: "choice" as const }]),
        { facet: "plays", label: "Times played", kind: "number" },
        { facet: "last", label: "Last played", kind: "date" },
        { facet: "first", label: "First played", kind: "date" },
      ],
      suggestions,
      summary: `${count(plays, "play", "plays")}, ${count(list.length, one, many)}`,
      notes,
      errors: list.length ? [] : [`These files don't name any ${many}.`],
      questions: [`Which ${one} do you like more?`],
      name: label,
    };
  },
};
