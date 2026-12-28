// How plays become tracks, albums and artists: what is the same thing, what isn't, and what can't be told.
import { describe, expect, it } from "vitest";
import { MediaData } from "@/domain/media";
import { AMBIGUOUS, ambiguous, musicMedia, readScrobble, stableId, tally, type Scrobble } from "@/domain/music";

const ID = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
type Play = { at?: number; artist?: string; track?: string; album?: string; ids?: { artist?: string; track?: string; album?: string } };
/** A row as Last.fm sends it: missing ids are empty strings. */
const row = ({ at = 1_700_000_000, artist = "Radiohead", track = "Creep", album = "Pablo Honey", ids = {} }: Play = {}) => ({
  artist: { mbid: ids.artist ?? "", "#text": artist },
  mbid: ids.track ?? "",
  album: { mbid: ids.album ?? "", "#text": album },
  name: track,
  image: [{ size: "small", "#text": "https://lastfm.freetls.fastly.net/i/u/34s/x.png" }],
  url: "https://www.last.fm/music/x",
  date: { uts: String(at), "#text": "14 Nov 2023, 22:13" },
});
const play = (p: Play = {}) => readScrobble(row(p)) as Scrobble;
const library = (...plays: Play[]) => musicMedia(tally(plays.map(play)));
const names = (rows: { data: { title: string; subtitle?: string[]; plays?: number } }[]) => rows.map((r) => [r.data.title, r.data.subtitle, r.data.plays]);

describe("reading a row", () => {
  it("skips the track playing now and rows without a time or a name", () => {
    expect(readScrobble({ ...row(), "@attr": { nowplaying: "true" } })).toBeNull();
    expect(readScrobble({ ...row(), date: undefined })).toBeNull();
    expect(readScrobble(row({ at: 0 }))).toBeNull();
    expect(readScrobble(row({ track: " " }))).toBeNull();
    expect(readScrobble(row({ artist: "" }))).toBeNull();
    for (const junk of [null, 7, "x", {}, []]) expect(readScrobble(junk)).toBeNull();
  });

  it("keeps only text a database takes, and only well-formed ids", () => {
    const s = play({ track: `Tab\tnull\u0000 half\ud83d ${"x".repeat(600)}`, album: "", ids: { track: "nope", artist: ID(1).toUpperCase() } });
    expect(s.track.name).toMatch(/^Tab null half x+$/);
    expect(s.track.name.length).toBeLessThanOrEqual(500);
    expect([s.track.mbid, s.artist.mbid, s.album]).toEqual([null, ID(1), null]);
    expect(play({ track: `${"x".repeat(499)}😀` }).track.name).toBe("x".repeat(499));
  });
});

describe("identity", () => {
  it("goes by MusicBrainz id when there is one, whatever the names say", () => {
    const { track, album, artist } = library(
      { at: 100, ids: { artist: ID(1), album: ID(2), track: ID(3) } },
      { at: 300, artist: "RADIOHEAD", track: "Creep (Explicit)", album: "Pablo Honey (Deluxe)", ids: { artist: ID(1), album: ID(2), track: ID(3) } },
      { at: 200, ids: { artist: ID(1), album: ID(2), track: ID(3) } },
    );
    // The names are the latest play's.
    expect(names(track)).toEqual([["Creep (Explicit)", ["RADIOHEAD", "Pablo Honey (Deluxe)"], 3]]);
    expect(names(album)).toEqual([["Pablo Honey (Deluxe)", ["RADIOHEAD"], 3]]);
    expect(names(artist)).toEqual([["RADIOHEAD", [], 3]]);
    expect(track[0].data).toMatchObject({ firstWatched: "1970-01-01T00:01:40.000Z", lastWatched: "1970-01-01T00:05:00.000Z" });
  });

  it("evens out typography, and nothing else, without one", () => {
    const { track } = library({ track: "Don’t  Stop" }, { track: "don't stop" }, { track: "ＤＯＮ'Ｔ ＳＴＯＰ" }, { track: "Dont Stop" });
    expect(names(track).map(([t, , n]) => [t, n])).toEqual([["ＤＯＮ'Ｔ ＳＴＯＰ", 3], ["Dont Stop", 1]]);
    expect(library({ artist: "Björk" }, { artist: "Bjork" }).artist).toHaveLength(2);
  });

  it("keeps live versions, remixes, remasters and covers apart", () => {
    const titles = ["Creep", "Creep (Live)", "Creep - Remastered 2009", "Creep (Remix)", "Creep [Acoustic]"];
    const { track } = library(...titles.map((t) => ({ track: t })), { artist: "Scala & Kolacny Brothers" });
    expect(track).toHaveLength(6);
    expect(new Set(track.map((t) => t.externalKey)).size).toBe(6);
    expect(track.every((t) => !t.data.subtitle?.includes(AMBIGUOUS))).toBe(true);
  });

  it("tells a track apart by album, and an album apart by artist", () => {
    const { track, album } = library({}, { album: "The Best Of" }, { album: "" }, { artist: "Other", track: "Song" });
    expect(names(track)).toEqual([["Creep", ["Radiohead", "Pablo Honey"], 1], ["Creep", ["Radiohead", "The Best Of"], 1], ["Creep", ["Radiohead"], 1], ["Song", ["Other", "Pablo Honey"], 1]]);
    expect(album).toHaveLength(3);
  });

  it("marks what reads alike with and without an id, and merges nothing", () => {
    const { track, album, artist } = library({ ids: { artist: ID(1), album: ID(2), track: ID(3) } }, { album: "" }, { album: "The Best Of" }, { artist: "Someone Else" });
    expect(names(artist)).toEqual([["Radiohead", [AMBIGUOUS], 1], ["Radiohead", [AMBIGUOUS], 2], ["Someone Else", [], 1]]);
    // "The Best Of" is another album, so its Creep may well be another take: not alike.
    expect(names(track)).toEqual([
      ["Creep", ["Radiohead", AMBIGUOUS, "Pablo Honey"], 1],
      ["Creep", ["Radiohead", AMBIGUOUS], 1],
      ["Creep", ["Radiohead", "The Best Of"], 1],
      ["Creep", ["Someone Else", "Pablo Honey"], 1],
    ]);
    expect(names(album).filter(([, s]) => (s as string[]).includes(AMBIGUOUS))).toEqual([]);
    // Two ids are two recordings, however alike.
    expect(ambiguous(tally([play({ ids: { track: ID(3) } }), play({ ids: { track: ID(4) } })])).size).toBe(0);
  });
});

describe("library rows", () => {
  it("fit the stored shape as it is, refer to the artist and have no image", () => {
    const out = library({ ids: { artist: ID(1) } });
    const id = Number(out.artist[0].externalKey);
    expect(Number.isSafeInteger(id) && id > 0).toBe(true);
    for (const rows of Object.values(out))
      for (const r of rows) {
        const data = MediaData.parse(r.data);
        expect(data).toMatchObject({ show: { id, name: "Radiohead" }, image: null, artwork: null, releaseYear: null, rating: null });
      }
    expect(JSON.stringify(out)).not.toContain("fastly");
  });

  it("gives an artist the same integer id every time", () => {
    // Rules in saved piles hold these: a change here would orphan them.
    expect([stableId("name:radiohead"), stableId(`mbid:${ID(1)}`)]).toEqual([1678416747214739, 352108620104806]);
    const ids = Array.from({ length: 50_000 }, (_, i) => stableId(`name:artist ${i}`));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every(Number.isSafeInteger)).toBe(true);
  });
});
