// @vitest-environment jsdom
// Listening histories and collections as files: what counts as a play, what is one thing, and what leaves
// the browser.
import { beforeEach, describe, expect, it } from "vitest";
import { adapterOf, emptySelection, readDocument, type AdapterPreview, type PreviewRow, type Selection } from "@/client/importAdapters";
import { pileOf, readRows } from "./adapter-support";
import { freshDb, seedAccount, sessionFor, testEnv } from "./support";

type Stream = [ts: string, artist: string, track: string, album?: string | null, ms?: number];
const json = (rows: unknown, name = "Streaming_History_Audio_2024.json") => new File([JSON.stringify(rows)], name, { type: "application/json" });
const extended = (rows: Stream[], ...more: object[]) =>
  json([...rows.map(([ts, artist, track, album = "Album", ms = 200_000]) => ({ ts, ms_played: ms, ip_addr: "SECRET-IP", conn_country: "SECRET", master_metadata_track_name: track, master_metadata_album_artist_name: artist, master_metadata_album_album_name: album, spotify_track_uri: "spotify:track:SECRET", episode_name: null })), ...more]);
const simple = (rows: Stream[], ...more: object[]) => json([...rows.map(([endTime, artistName, trackName, , msPlayed = 200_000]) => ({ endTime, artistName, trackName, msPlayed })), ...more], "StreamingHistory_music_0.json");
const csv = (text: string) => new File([text], "plays.csv");
const choose = (kind: string, start = "all", more: Partial<Selection> = {}) => ({ choices: { kind, start }, ...more });
const cards = (rows: PreviewRow[]) => rows.map((r) => [r.name, r.subtitle, r.facets.plays]);
const read = async (files: File[], s: Partial<Selection> = choose("track")) => readRows("music", files, s);

const HISTORY: Stream[] = [
  ["2023-03-01T10:00:00Z", "Radiohead", "Airbag", "OK Computer"],
  ["2023-03-02T10:00:07Z", "Radiohead", "Airbag", "OK Computer"],
  ["2024-05-02T10:00:07Z", "Radiohead", "Lucky", "OK Computer"],
  ["2024-05-03T10:00:07Z", "Björk", "Jóga", "Homogenic"],
];

describe("Spotify's extended history", () => {
  it("adds plays up per album, track and artist, each with its own identity", async () => {
    const files = [extended(HISTORY)];
    const { preview } = await readRows("music", files);
    expect(preview.choices.map((c) => [c.label, c.value, c.options.map((o) => o.label)])).toEqual([
      ["Rank", "album", ["Albums (2)", "Tracks (3)", "Artists (2)"]],
      ["Start with", "all", ["Everything", "Played 10+ times", "This year"]],
    ]);
    expect(preview).toMatchObject({ summary: "4 plays, 2 albums", notes: [], errors: [], questions: ["Which album do you like more?"], name: "Albums" });
    const by = async (kind: string) => (await read(files, choose(kind))).rows;
    expect(cards(await by("album"))).toEqual([["Homogenic", "Björk", 1], ["OK Computer", "Radiohead", 3]]);
    expect(cards(await by("track"))).toEqual([["Jóga", "Björk · Homogenic", 1], ["Airbag", "Radiohead · OK Computer", 2], ["Lucky", "Radiohead · OK Computer", 1]]);
    expect(cards(await by("artist"))).toEqual([["Björk", null, 1], ["Radiohead", null, 3]]);
    expect((await by("track"))[1].facets).toEqual({ plays: 2, first: "2023-03-01", last: "2023-03-02", artist: "Radiohead" });
    const all = (await Promise.all(["album", "track", "artist"].map(by))).flat();
    expect(new Set(all.map((r) => r.identity)).size).toBe(all.length);
  });

  it("leaves out podcasts, audiobooks and what was skipped, and says how many", async () => {
    const episode = { ts: "2024-01-01T00:00:00Z", ms_played: 900_000, master_metadata_track_name: null, master_metadata_album_artist_name: null, episode_name: "Episode", episode_show_name: "Show" };
    const { rows, preview } = await read([extended([...HISTORY, ["2024-06-01T00:00:00Z", "X", "Skipped", "Y", 29_999], ["2024-06-01T00:00:00Z", "X", "Just", "Y", 30_000]], episode, { ...episode, episode_name: null, audiobook_title: "Book" })]);
    expect(rows.map((r) => r.name)).toEqual(["Jóga", "Airbag", "Lucky", "Just"]);
    expect(preview.notes).toEqual(["2 podcast, audiobook and other entries left out.", "1 stream under 30 seconds left out."]);
  });
});

describe("Spotify's short history", () => {
  it("has no albums, so tracks come first", async () => {
    const podcast = { endTime: "2024-01-01 10:00", podcastName: "Show", episodeName: "Episode", msPlayed: 900_000 };
    const { rows, preview } = await readRows("music", [simple([["2024-01-01 10:00", "Radiohead", "Airbag"], ["2024-01-02 10:00", "Radiohead", "Airbag"], ["2024-01-02 10:00", "Radiohead", "Skip", null, 100]], podcast)]);
    expect(cards(rows)).toEqual([["Airbag", "Radiohead", 2]]);
    expect(preview.questions).toEqual(["Which track do you like more?"]);
    expect(preview.notes).toHaveLength(2);
    expect((await readRows("music", [simple([["2024-01-01 10:00", "A", "B"]])], choose("album"))).preview.errors).toEqual(["These files don't name any albums."]);
  });

  it("refuses other JSON", async () => {
    const bad = (f: File) => expect(readDocument(adapterOf("music"), f)).rejects;
    await bad(json({ playlists: [] })).toThrow("This isn't a Spotify streaming history.");
    await bad(json([{ artistName: "A", trackName: "B" }])).toThrow("This isn't a Spotify streaming history.");
    await bad(new File(["[{"], "x.json")).toThrow("damaged or incomplete");
    const huge = json([]);
    Object.defineProperty(huge, "size", { value: 51 * 1024 * 1024 });
    await bad(huge).toThrow("larger than 50 MB");
  });
});

describe("several files", () => {
  it("count a play that is in two of them once, and repeats within one each time", async () => {
    const twice: Stream = ["2024-05-02T10:00:07Z", "Radiohead", "Lucky", "OK Computer"];
    const a = extended([...HISTORY, twice]);
    const b = extended([twice, ["2024-05-02T10:00:08Z", "Radiohead", "Lucky", "OK Computer"], ["2024-05-02T10:00:07Z", "Björk", "Lucky", "X"]]);
    const { rows, preview } = await read([b, a, a]);
    expect(cards(rows).find((c) => c[0] === "Lucky" && c[1] === "Radiohead · OK Computer")?.[2]).toBe(3);
    expect(preview.summary).toBe("7 plays, 4 tracks");
    expect(preview.notes).toEqual(["6 plays in more than one file, counted once."]);
  });

  it("recognize a play in the short form, which has no seconds, and count its other ones", async () => {
    const short = simple([["2024-05-02 10:00", "Radiohead", "Lucky"], ["2024-05-02 10:00", "Björk", "Jóga"], ["2024-07-02 10:00", "Radiohead", "Lucky"]]);
    for (const files of [[extended(HISTORY), short], [short, extended(HISTORY)]]) {
      const { rows, preview } = await read(files, choose("artist"));
      expect(cards(rows)).toEqual([["Björk", null, 2], ["Radiohead", null, 4]]);
      expect(preview.notes).toEqual(["1 play in more than one file, counted once."]);
      expect(cards((await read(files)).rows)).toContainEqual(["Lucky", "Radiohead", 1]);
    }
  });

  it("take the larger of two totals for one thing", async () => {
    const list = (n: number, day: string) => csv(`Artist,Album,Track,Last Played,Play Count\nA,B,One,${day},${n}\nA,B,Two,,0\n`);
    const { rows } = await read([list(12, "2024-05-01"), list(10, "2024-01-01")]);
    expect(rows.map((r) => [r.name, r.facets.plays, r.facets.first, r.facets.last])).toEqual([["One", 12, null, "2024-05-01"], ["Two", 0, null, null]]);
  });
});

describe("a sheet", () => {
  it("reads times however they are written, and counts a row as one play without a count", async () => {
    const times = ["2024-01-05T12:34:56Z", "2024-01-05 14:34:56+02:00", "2024-01-05 12:34:56", "1704458096", "1704458096000", '"05 Jan 2024, 12:34"', "01/05/2024 12:34 PM"];
    const { rows, preview } = await read([csv(`artist,track,played at\n${times.map((t, i) => `A,T${i},${t}`).join("\n")}\nA,T9,soon\n,No artist,\n`)]);
    expect(rows.map((r) => [r.facets.plays, r.facets.last])).toEqual([...times.map(() => [1, "2024-01-05"]), [1, null]]);
    expect(preview.notes).toEqual(["1 date couldn't be read. Those plays count, but not as from any day.", "1 row without an artist left out."]);
    // The first five are one moment: one play, had they been one track in two files.
    const same = times.slice(0, 5).map((t) => csv(`artist,track,played at\nA,Song,${t}\n`));
    expect(cards((await read(same)).rows)).toEqual([["Song", "A", 1]]);
  });

  it("ranks a collection of albums, or a list of artists", async () => {
    const { rows, preview } = await readRows("music", [csv("Artist,Album\nRadiohead,Kid A\nBjörk,Post\n")]);
    expect(cards(rows)).toEqual([["Post", "Björk", 1], ["Kid A", "Radiohead", 1]]);
    expect(preview.choices[0].options.map((o) => o.label)).toEqual(["Albums (2)", "Tracks (0)", "Artists (2)"]);
    expect((await readRows("music", [csv("Artist\nRadiohead\nBjörk\n")])).preview).toMatchObject({ name: "Artists", errors: [] });
  });

  it("uses covers only from a column you chose, and only https ones", async () => {
    const doc = await readDocument(adapterOf("music"), csv("Artist,Album,Track,Image\nA,B,One,https://img.example/b.jpg\nA,C,Two,http://img.example/c.jpg\n"));
    const parse = (image: number | null, kind: string) => adapterOf("music").parse([{ ...doc, mapping: { ...doc.mapping, image } }], { ...emptySelection(), ...choose(kind) }) as AdapterPreview;
    expect(doc.mapping.image).toBeNull();
    expect(parse(null, "album").rows.some((r) => "imageUrl" in r)).toBe(false);
    expect(parse(3, "album").rows.map((r) => r.imageUrl)).toEqual(["https://img.example/b.jpg", undefined]);
    expect(parse(3, "track").rows.map((r) => r.imageUrl)).toEqual(["https://img.example/b.jpg", undefined]);
    expect(parse(3, "artist").rows.map((r) => r.imageUrl)).toEqual([undefined]);
    expect(parse(3, "album").notes).toEqual(["1 image link left out: it has to be an https:// address."]);
  });
});

describe("what is the same thing", () => {
  it("keeps versions apart and doesn't offer to join them", async () => {
    const titles = ["Creep", "Creep (Live)", "Creep - Remastered 2009", "Creep (Remix)", "CREEP"];
    const { rows, preview } = await read([extended(titles.map((t, i): Stream => [`2024-01-01T10:0${i}:01Z`, "Radiohead", t, "Pablo Honey"]))]);
    expect(rows.map((r) => [r.name, r.facets.plays]).sort()).toEqual([["CREEP", 2], ["Creep (Live)", 1], ["Creep (Remix)", 1], ["Creep - Remastered 2009", 1]]);
    expect(preview.suggestions).toEqual([]);
  });

  const alike: Stream[] = [["2024-01-01T10:00:01Z", "Radiohead", "Creep", "Pablo Honey"], ["2024-01-02T10:00:01Z", "Radiohead", "Creep", "Pablo Honey"], ["2023-01-02T10:00:01Z", "Radiohead", "Creep", "Creep EP"], ["2024-01-03T10:00:01Z", "Radiohead", "Lucky", "OK Computer"]];

  it("joins one song on two albums only when asked", async () => {
    const { rows, preview } = await read([extended(alike)]);
    expect(rows).toHaveLength(3);
    expect(preview.suggestions).toMatchObject([{ label: "Creep · Radiohead", detail: "2 look like the same track, on Creep EP, Pablo Honey." }]);
    const { rows: one } = await read([extended(alike)], choose("track", "all", { merges: [preview.suggestions[0].id] }));
    expect(cards(one)).toEqual([["Creep", "Radiohead · Pablo Honey", 3], ["Lucky", "Radiohead · OK Computer", 1]]);
    expect(one[0].facets).toMatchObject({ first: "2023-01-02", last: "2024-01-02" });
    // The same item when a later file has only one of the two.
    const later = await read([extended([alike[0], alike[3]])], choose("track", "all", { merges: [preview.suggestions[0].id] }));
    expect(later.rows.map((r) => r.identity)).toEqual(one.map((r) => r.identity));
  });

  it("goes by MusicBrainz ID, and marks what reads the same without one", async () => {
    const id = (n: number) => `0000000${n}-0000-4000-8000-000000000000`;
    const { rows, preview } = await read([csv(`artist,track,album,track mbid\nA,Song,X,${id(1)}\nA,Song (Mono),X,${id(1)}\nA,Song (Mono),X,\nA,Other,X,\n`)]);
    expect(rows.map((r) => [r.name, r.facets.plays, !!r.flag])).toEqual([["Other", 1, false], ["Song (Mono)", 2, true], ["Song (Mono)", 1, true]]);
    expect(preview.suggestions).toHaveLength(1);
    expect((await read([csv(`artist,track,album,track mbid\nA,Song,X,${id(1)}\nA,Song,X,\n`)], choose("track", "all", { merges: preview.suggestions.map((s) => s.id) }))).rows.map((r) => r.name)).toHaveLength(2);
  });
});

describe("choosing which", () => {
  const now = new Date().getFullYear();
  const often: Stream[] = Array.from({ length: 10 }, (_, i) => [`${now - 2}-05-01T10:0${i}:01Z`, "Radiohead", "Airbag", "OK Computer"]);
  const files = [extended([...often, [`${now}-01-01T10:00:01Z`, "Björk", "Jóga", "Homogenic"], [`${now - 1}-01-02T10:00:01Z`, "Björk", "Hunter", "Homogenic"]])];
  const names = async (s: Partial<Selection>) => (await read(files, s)).rows.map((r) => r.name);

  it("starts with everything, what was played often, or this year", async () => {
    expect(await names(choose("track"))).toEqual(["Hunter", "Jóga", "Airbag"]);
    expect(await names(choose("track", "often"))).toEqual(["Airbag"]);
    expect(await names(choose("track", "year"))).toEqual(["Jóga"]);
    expect(await names(choose("artist", "often"))).toEqual(["Radiohead"]);
  });

  it("filters by plays, dates and artist", async () => {
    const by = (filters: Selection["filters"], kind = "track") => names(choose(kind, "all", { filters }));
    expect(await by({ plays: { max: "9" } })).toEqual(["Hunter", "Jóga"]);
    expect(await by({ last: { min: `${now - 1}-01-01`, max: `${now - 1}-12-31` } })).toEqual(["Hunter"]);
    expect(await by({ first: { max: `${now - 2}-12-31` } })).toEqual(["Airbag"]);
    expect(await by({ artist: ["Björk"] })).toEqual(["Hunter", "Jóga"]);
    expect(await by({ artist: ["Björk"] }, "album")).toEqual(["Homogenic"]);
    expect((await read(files, choose("artist"))).preview.filters.map((f) => f.facet)).toEqual(["plays", "last", "first"]);
  });
});

describe("a pile", () => {
  let session: string;
  beforeEach(async () => {
    testEnv();
    const base = await freshDb();
    session = await sessionFor(base, await seedAccount(base));
  });

  it("keeps its comparisons through a newer, partial history, and is sent names only", async () => {
    const pile = pileOf(session, "music");
    await pile.create((await read([extended(HISTORY)])).rows);
    await pile.judge();
    const newer = await read([extended([["2025-01-03T11:22:33Z", "RADIOHEAD", "Airbag", "OK Computer"], ["2025-01-04T11:22:33Z", "Radiohead", "Reckoner", "In Rainbows"]])]);
    expect(adapterOf("music").keepsMissing).toBe(true);
    expect(await pile.update(newer.rows, { keepMissing: true })).toMatchObject({ added: [{ name: "Reckoner" }], removed: [] });
    expect((await pile.get()).events).toHaveLength(1);
    expect((await pile.names()).sort()).toEqual(["Airbag", "Jóga", "Lucky", "Reckoner"]);
    for (const body of pile.sent) {
      for (const secret of ["2023", "2024", "2025", "SECRET", "plays", "spotify:", "10:00", "11:22"]) expect(body.replace(/"(key|importId|requestId|digest|pile)":"[^"]*"/g, "")).not.toContain(secret);
      for (const r of JSON.parse(body).rows) expect(Object.keys(r).sort()).toEqual(["key", "name", "subtitle"]);
    }
  });
});

it("reads 200,000 streams in seconds, and once per set of files", async () => {
  const rows = Array.from({ length: 200_000 }, (_, i): Stream => [new Date(1.6e12 + i * 200_000).toISOString().replace(".000", ""), `Artist ${i % 1500}`, `Track ${(i * 7) % 30_000}`, `Album ${i % 6000}`]);
  const a = adapterOf("music");
  const docs = await Promise.all([0, 50_000, 100_000, 150_000, 150_000].map((from) => readDocument(a, extended(rows.slice(from, from + 50_000)))));
  const time = (s: Partial<Selection>) => {
    const t = performance.now();
    const p = a.parse(docs, { ...emptySelection(), ...s });
    return [performance.now() - t, p] as const;
  };
  const [first, preview] = time({});
  expect(preview.summary).toBe("200,000 plays, 6,000 albums");
  const [again] = time(choose("artist"));
  expect(first).toBeLessThan(8000);
  expect(again).toBeLessThan(first);
});
