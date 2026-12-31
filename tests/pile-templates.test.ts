import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { call, freshDb, seedAccount, sessionFor, testEnv } from "./support";
import { sha256 } from "@/server/crypto";
import { db } from "@/server/db";
import { promoteMedia, type MediaUpsert } from "@/server/library";
import { publicTemplate, savedPile } from "@/server/pile-templates";
import { dispatch } from "@/server/routes";
import { coverId, publicSnapshot } from "@/server/shares";
import type { MediaDataInput, ScreenUnit } from "@/domain/media";
import { guestActionsValid, labelProblems, plainText, type GuestAction, type PileTemplate } from "@/domain/pile-template";
import { defaultConfig, type Unit } from "@/domain/types";

const IMG = "https://walter-r2.trakt.tv/images";
const WEBP = Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64");
const art = (kind: string, id: number) => `${IMG}/${kind}/${id}/posters/thumb/p.jpg.webp`;

const personal = { plays: 7, rating: 9, ratedAt: "2024-03-04", firstWatched: "2023-01-02", lastWatched: "2024-02-03", watchlisted: true, watchlistedAt: "2024-05-06", genres: ["Drama"] };
const row = (key: string, title: string, data: Partial<MediaDataInput> = {}): MediaUpsert => ({ externalKey: key, data: { title, ...personal, ...data } });
const SHOW = { id: 10, name: "Severance" };

let session: string;
let owner: string;
let guest: string;
let guestId: string;
let fetches: string[];
const promote = (unit: ScreenUnit, rows: MediaUpsert[]) => db().transaction((tx) => promoteMedia(tx, owner, "trakt", unit, rows));

beforeEach(async () => {
  testEnv();
  const database = await freshDb();
  owner = await seedAccount(database);
  session = await sessionFor(database, owner);
  guestId = await seedAccount(database, { books: [] });
  guest = await sessionFor(database, guestId);
  fetches = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    fetches.push(String(input instanceof Request ? input.url : input));
    return new Response(WEBP, { status: 200, headers: { "content-type": "image/webp" } });
  });
  await promote("movie", [row("1", "Arrival", { releaseYear: 2016, artwork: art("movies", 1), subtitle: ["2016"] }), row("2", "Heat", { releaseYear: 1995, artwork: art("movies", 2) }), row("3", "Dune")]);
  await promote("show", [row("10", "Severance", { releaseYear: 2022, artwork: art("shows", 10), show: SHOW, subtitle: ["2022", "Apple TV+"] }), row("11", "Andor", { releaseYear: 2022, show: { id: 11, name: "Andor" } })]);
  await promote("season", [row("10:1", "Season 1", { show: SHOW, seasonNumber: 1 }), row("10:0", "Specials", { show: SHOW, seasonNumber: 0 })]);
  await promote("episode", [row("1001", "Good News About Hell", { show: SHOW, seasonNumber: 1, episodeNumber: 1 }), row("1002", "Half Loop", { show: SHOW, seasonNumber: 1, episodeNumber: 2 })]);
});
afterEach(() => vi.unstubAllGlobals());

const mkShelf = async (unit: Unit) => {
  const r = await call("POST", "/api/shelves", { session, body: { name: `${unit} pile`, question: `Which ${unit} did you like more?`, config: defaultConfig({ unit, seed: { kind: "ratings" } }) } });
  expect(r.status).toBe(201);
  return r.body.id as string;
};
const importPile = async (rows: { name: string; subtitle?: string; imageUrl?: string }[] = [{ name: "Blue", subtitle: "Joni Mitchell", imageUrl: "https://img.example.com/blue.jpg" }, { name: "Kid A", subtitle: "Radiohead" }, { name: "Pet Sounds" }]) => {
  const r = await call("POST", "/api/imports", { session, body: { importId: randomUUID(), name: "Albums", question: "Which do you prefer?", rows } });
  expect(r.status).toBe(201);
  return r.body.id as string;
};
const preview = (pile: string, options: unknown = null, s = session) => call("POST", `/api/shelves/${pile}/template/preview`, { session: s, body: { options } });
const send = (pile: string, options: unknown, digest: string, s = session) => call("POST", `/api/shelves/${pile}/template`, { session: s, body: { options, digest, confirmed: true } });
/** Preview with some choices changed, then publish what was previewed. */
const publish = async (pile: string, change: Record<string, unknown> = {}) => {
  const first = await preview(pile);
  const options = { ...first.body.options, ...change };
  const p = await preview(pile, options);
  expect(p.status).toBe(200);
  const r = await send(pile, options, p.body.digest);
  expect(r.status).toBe(200);
  return { version: r.body.version as number, url: r.body.url as string | null, token: (r.body.url as string | null)?.split("/t/")[1] ?? "", preview: p.body, options };
};
const live = async (token: string) => (await publicTemplate(token))!;
const entry = (t: PileTemplate, name: string) => t.entries.find((e) => e.name === name)!;
const act = async (pile: string, action: unknown, s = session) => {
  const shelf = await call("GET", `/api/shelves/${pile}`, { session: s });
  const r = await call("POST", `/api/shelves/${pile}/actions`, { session: s, body: { actionId: randomUUID(), revision: shelf.body.shelf.revision, action } });
  expect(r.status).toBe(200);
};
const pile = async (id: string, s = session) => (await call("GET", `/api/shelves/${id}`, { session: s })).body;
const claim = (token: string, body: { claimId?: string; version?: number; actions?: GuestAction[]; another?: boolean } = {}, s: string | undefined = guest) =>
  call("POST", `/api/template/${token}/claim`, { session: s, body: { claimId: randomUUID(), version: 1, actions: [], ...body } });
const image = (token: string, id: string) => dispatch(new Request(`http://localhost:3000/api/template/${token}/artwork/${id}`), ["template", token, "artwork", id]);
const ownArt = (url: string, s: string) => dispatch(new Request(`http://localhost:3000${url}`, { headers: { cookie: `bs_session=${s}` } }), url.slice(5).split("/"));
const count = async (table: string) => (await db().query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;

const forbidden = () => ["plays", "rating", "rank", "tier", "firstWatched", "lastWatched", "watchlist", "genres", "Drama", "Apple TV+", "2024", "2023", "username", "reader", "account", owner, "walter-r2", "trakt.tv", "hardcover.app", "http", "bookIds", "externalKey", "external_key", "source", "\"m:", "\"b:", "img.example.com"];
const noLeaks = (payload: unknown) => {
  const text = JSON.stringify(payload);
  for (const f of forbidden()) expect(text).not.toContain(f);
};

describe("the public payload", () => {
  const labels: [Unit, [string, string][]][] = [
    ["movie", [["Arrival", "2016"], ["Dune", ""], ["Heat", "1995"]]],
    ["show", [["Andor", "2022"], ["Severance", "2022"]]],
    ["season", [["Severance · Season 1", ""], ["Severance · Specials", ""]]],
    ["episode", [["Good News About Hell", "Severance · S01E01"], ["Half Loop", "Severance · S01E02"]]],
  ];
  for (const [unit, expected] of labels) {
    it(`${unit}: labels and opaque ids, nothing else`, async () => {
      const p = await publish(await mkShelf(unit));
      const { template, version } = await live(p.token);
      expect(version).toBe(1);
      expect(Object.keys(template).sort()).toEqual(["creator", "entries", "instructions", "question", "title", "unit"]);
      expect(template).toMatchObject({ title: `${unit} pile`, question: `Which ${unit} did you like more?`, unit, creator: null, instructions: null });
      for (const e of template.entries) {
        expect(Object.keys(e).sort()).toEqual(["art", "id", "name", "subtitle"]);
        expect(e.id).toMatch(/^[A-Za-z0-9_-]{12}$/);
      }
      expect(template.entries.map((e) => [e.name, e.subtitle]).sort()).toEqual(expected);
      noLeaks(template);
      // What the creator approved is what is public.
      const strip = (t: PileTemplate) => ({ ...t, entries: t.entries.map(({ id: _, ...e }) => e).sort((a, b) => (a.name < b.name ? -1 : 1)) });
      expect(strip(template)).toEqual(strip(p.preview.template));
    });
  }

  it("books follow the share rules: non-public ones only when asked for", async () => {
    const shelf = await mkShelf("book");
    const p = await publish(shelf);
    const { template } = await live(p.token);
    expect(p.preview.omitted.nonPublic).toBe(1);
    expect(entry(template, "Exhalation")).toBeUndefined();
    expect(entry(template, "Dune")).toMatchObject({ subtitle: "Author 1", art: coverId("https://assets.hardcover.app/books/1.jpg") });
    noLeaks(template);
    await publish(shelf, { includeNonPublic: true });
    expect(entry((await live(p.token)).template, "Exhalation")).toBeTruthy();
  });

  it("imported items carry no artwork and none of the ranking, tiers or exclusions", async () => {
    const id = await importPile([{ name: "Blue", subtitle: "Joni Mitchell", imageUrl: "https://img.example.com/blue.jpg" }, { name: "Kid A" }, { name: "Pet Sounds" }, { name: "Loveless" }]);
    const { round, entities } = await pile(id);
    await act(id, { t: "judge", ...round.prompt, r: "b" });
    const key = (name: string) => entities.find((e: { name: string }) => e.name === name).key;
    await act(id, { t: "tier", keys: [key("Kid A")], tier: "S", before: null });
    await act(id, { t: "exclude", keys: [key("Loveless")] });
    const p = await publish(id);
    const { template } = await live(p.token);
    expect(template.entries.map((e) => e.name).sort()).toEqual(["Blue", "Kid A", "Pet Sounds"]);
    expect(template.entries.every((e) => e.art === null)).toBe(true);
    noLeaks(template);
    expect(JSON.stringify(p.preview)).not.toContain("img.example.com");
    expect((await db().query("SELECT artwork FROM pile_template_versions")).rows).toEqual([{ artwork: null }]);
  });

  it("stores entries by random id, so their order says nothing", async () => {
    const id = await importPile(Array.from({ length: 40 }, (_, i) => ({ name: `Album ${String(i).padStart(2, "0")}` })));
    const { template } = await live((await publish(id)).token);
    const ids = template.entries.map((e) => e.id);
    expect(ids).toEqual([...ids].sort((a, b) => (a < b ? -1 : 1)));
    const names = template.entries.map((e) => e.name);
    expect(names).not.toEqual([...names].sort());
  });

  it("names the creator only if they ask, and only by the display name they chose", async () => {
    const id = await importPile();
    expect((await preview(id, { ...(await preview(id)).body.options, showCreator: true })).body).toMatchObject({ creatorName: null, template: { creator: null } });
    await call("PATCH", "/api/account", { session, body: { displayName: "Ana" } });
    const first = await publish(id);
    expect((await live(first.token)).template.creator).toBeNull();
    await publish(id, { showCreator: true });
    expect((await live(first.token)).template.creator).toBe("Ana");
  });

  it("applies the creator's edits and removals, and cleans the text", async () => {
    const id = await importPile();
    const { items } = (await preview(id)).body;
    const key = (name: string) => items.find((i: { name: string }) => i.name === name).key;
    const p = await publish(id, {
      title: " Best \u202ealbums ",
      instructions: "One per artist.\u0007\n\n\n\nAlbums <b>only</b>.",
      edits: { [key("Blue")]: { name: "Blue (1971)", subtitle: "" } },
      removed: [key("Pet Sounds")],
    });
    const { template } = await live(p.token);
    expect(template).toMatchObject({ title: "Best albums", instructions: "One per artist.\n\nAlbums <b>only</b>." });
    expect(template.entries.map((e) => [e.name, e.subtitle]).sort()).toEqual([["Blue (1971)", ""], ["Kid A", "Radiohead"]]);
    // The pile keeps its own labels, and the next version starts from these choices.
    expect((await pile(id)).entities.map((e: { name: string }) => e.name)).toContain("Blue");
    expect((await preview(id)).body.options).toEqual(p.preview.options);
  });

  it("flags duplicates and missing names", () => {
    const e = (key: string, name: string, subtitle = "") => ({ key, name, subtitle });
    expect([...labelProblems([e("1", "Blue"), e("2", "blue"), e("3", "Blue", "Joni Mitchell"), e("4", " ")])]).toEqual([["1", "duplicate"], ["2", "duplicate"], ["4", "missing"]]);
    expect(plainText("a\tb\r\n\u2066c\ud83d")).toBe("a b\nc");
  });
});

describe("publishing", () => {
  it("refuses a stale preview, a blank name, and too few or too many items", async () => {
    const id = await importPile();
    const p = (await preview(id)).body;
    expect((await send(id, p.options, "d".repeat(43))).body.error).toBe("stale_preview");
    await act(id, { t: "exclude", keys: [p.items[0].key] });
    expect((await send(id, p.options, p.digest)).body.error).toBe("stale_preview");
    const attempt = async (pileId: string, change: object) => {
      const options = { ...(await preview(pileId)).body.options, ...change };
      return (await send(pileId, options, (await preview(pileId, options)).body.digest)).body.error;
    };
    expect(await attempt(id, { edits: { [p.items[1].key]: { name: "" } } })).toBe("missing_label");
    expect(await attempt(id, { removed: [p.items[1].key] })).toBe("template_size");
    expect(await attempt(await importPile(Array.from({ length: 501 }, (_, i) => ({ name: `Item ${i}` }))), {})).toBe("template_size");
    expect(await count("pile_templates")).toBe(0);
  });

  it("belongs to the pile's owner and needs a copyright contact", async () => {
    const id = await importPile();
    const p = (await preview(id)).body;
    expect((await preview(id, null, guest)).status).toBe(404);
    expect((await send(id, p.options, p.digest, guest)).status).toBe(404);
    expect((await call("DELETE", `/api/shelves/${id}/template`, { session: guest })).status).toBe(404);
    delete process.env.TAKEDOWN_EMAIL;
    (await import("@/server/config")).resetConfigCache();
    expect((await preview(id)).body.enabled).toBe(false);
    expect((await send(id, p.options, p.digest)).body.error).toBe("publishing_disabled");
  });

  it("stores only a hash of the token", async () => {
    const { token, url } = await publish(await importPile());
    expect(url).toBe(`http://localhost:3000/t/${token}`);
    expect((await db().query("SELECT digest FROM pile_templates")).rows).toEqual([{ digest: sha256(token) }]);
    for (const t of ["pile_templates", "pile_template_versions"]) expect(JSON.stringify((await db().query(`SELECT * FROM ${t}`)).rows)).not.toContain(token);
  });

  it("a new version keeps the link and the ids of what carries over, even after a break", async () => {
    const id = await importPile();
    const v1 = await publish(id);
    const one = (await live(v1.token)).template;
    const blue = v1.preview.items.find((i: { name: string }) => i.name === "Blue").key;
    const v2 = await publish(id, { removed: [blue], title: "Again" });
    expect(v2).toMatchObject({ version: 2, url: null });
    const two = await live(v1.token);
    expect(two).toMatchObject({ version: 2, template: { title: "Again" } });
    expect(entry(two.template, "Kid A").id).toBe(entry(one, "Kid A").id);
    await publish(id, { removed: [] });
    expect(entry((await live(v1.token)).template, "Blue").id).toBe(entry(one, "Blue").id);
    // Publishing exactly the same thing again is not another version.
    expect(await publish(id)).toMatchObject({ version: 3, url: null });
  });

  it("withdrawing ends the link for good and publishing again makes another", async () => {
    const id = await importPile();
    const first = await publish(id);
    expect((await call("DELETE", `/api/shelves/${id}/template`, { session })).status).toBe(200);
    expect(await publicTemplate(first.token)).toBeNull();
    expect((await call("GET", `/api/template/${first.token}`)).body.error).toBe("template_withdrawn");
    expect((await claim(first.token)).status).toBe(410);
    expect((await preview(id)).body.current).toBeNull();
    const second = await publish(id);
    expect(second.token).toMatch(/^.{43}$/);
    expect(second.token).not.toBe(first.token);
    expect(await publicTemplate(first.token)).toBeNull();
    expect((await call("GET", `/api/template/${second.token}`)).body).toEqual({ version: 1 });
  });

  it("goes with the source pile and with the account; saved piles stay", async () => {
    const id = await importPile();
    const { token } = await publish(id);
    const mine = (await claim(token)).body.id;
    expect((await call("DELETE", `/api/shelves/${id}`, { session })).status).toBe(200);
    expect(await publicTemplate(token)).toBeNull();
    expect((await claim(token)).status).toBe(410);
    expect((await pile(mine, guest)).entities).toHaveLength(3);

    const again = await publish(await importPile());
    const claimId = randomUUID();
    const other = (await claim(again.token, { claimId })).body.id;
    await call("DELETE", "/api/account", { session });
    expect(await publicTemplate(again.token)).toBeNull();
    expect(await count("pile_template_versions")).toBe(0);
    expect((await pile(other, guest)).entities).toHaveLength(3);
    expect((await claim(again.token, { claimId })).body.id).toBe(other); // a repeated save still finds its pile
  });

  it("leaves shares alone", async () => {
    const id = await mkShelf("movie");
    const options = { title: "My picks", showQuestion: true, scope: { kind: "ranking" } };
    const p = await call("POST", `/api/shelves/${id}/share/preview`, { session, body: options });
    const share = (await call("POST", `/api/shelves/${id}/share`, { session, body: { options, digest: p.body.digest, confirmed: true } })).body.url.split("/share/")[1];
    const before = await publicSnapshot(share);
    const t = await publish(id);
    await call("DELETE", `/api/shelves/${id}/template`, { session });
    expect(await publicSnapshot(share)).toEqual(before);
    expect(await publicSnapshot(t.token)).toBeNull();
    expect(await publicTemplate(share)).toBeNull();
  });
});

describe("artwork", () => {
  it("serves only this template's images, from the cache, and none once taken down", async () => {
    const id = await mkShelf("movie");
    const { token } = await publish(id);
    const { template } = await live(token);
    const art1 = entry(template, "Arrival").art!;
    expect(art1).toBe(coverId(art("movies", 1)));
    const res = await image(token, art1);
    expect([res.status, res.headers.get("content-type"), res.headers.get("cache-control")]).toEqual([200, "image/webp", "public, max-age=86400"]);
    expect(fetches).toEqual([art("movies", 1)]);
    for (const bad of [coverId(art("shows", 10)), "x", encodeURIComponent(art("movies", 1))]) expect((await image(token, bad)).status).toBe(404);
    expect((await image("a".repeat(43), art1)).status).toBe(404);

    const saved = (await claim(token)).body.id;
    const { items } = await pile(saved, guest);
    const copy = items.find((i: { title: string }) => i.title === "Arrival").image.url;
    expect(copy).toMatch(/^\/api\/artwork\/\d+$/);
    noLeaks(items.map((i: { title: string; image: unknown }) => [i.title, i.image]));
    expect((await ownArt(copy, guest)).status).toBe(200);
    expect((await ownArt(copy, session)).status).toBe(404); // someone else's pile

    await db().query("INSERT INTO cover_blocks(image_id) VALUES ($1)", [art1]);
    expect((await image(token, art1)).status).toBe(404);
    expect((await ownArt(copy, guest)).status).toBe(404);
    expect(entry((await live(token)).template, "Arrival").art).toBeNull();
    const later = await sessionFor(db(), await seedAccount(db(), { books: [] }));
    const clean = await pile((await claim(token, {}, later)).body.id, later);
    expect(clean.items.find((i: { title: string }) => i.title === "Arrival").image).toBeNull();
    expect(clean.items.find((i: { title: string }) => i.title === "Heat").image).not.toBeNull();
  });

  it("sends the browser to Hardcover for a book cover, and never fetches or stores it", async () => {
    const { token } = await publish(await mkShelf("book"));
    const { template } = await live(token);
    const res = await image(token, entry(template, "Dune").art!);
    expect([res.status, res.headers.get("location")]).toEqual([302, "https://assets.hardcover.app/books/1.jpg"]);
    const { items } = await pile((await claim(token)).body.id, guest);
    const mine = await ownArt(items.find((i: { title: string }) => i.title === "Dune").image.url, guest);
    expect([mine.status, mine.headers.get("cache-control")]).toEqual([302, "private, max-age=86400"]);
    expect(fetches).toEqual([]);
    expect(await count("artwork_cache")).toBe(0);
  });
});

describe("saving a guest's ranking", () => {
  it("makes a private, frozen pile with every choice, and tells the creator nothing", async () => {
    const source = await importPile();
    const { token } = await publish(source);
    const before = await pile(source);
    const { template } = await live(token);
    const [a, b, c] = ["Blue", "Kid A", "Pet Sounds"].map((n) => entry(template, n).id);
    const actions: GuestAction[] = [
      { t: "judge", a, b, r: "b" },
      { t: "judge", a: b, b: c, r: "b" },
      { t: "undo", ref: 2 },
      { t: "judge", a: b, b: c, r: "a" },
      { t: "skipSide", key: a, other: c },
      { t: "tier", keys: [b], tier: "S", before: null },
      { t: "exclude", keys: [c] },
      { t: "restore", keys: [c] },
    ];
    const r = await claim(token, { actions });
    expect(r.status).toBe(201);
    const mine = await pile(r.body.id, guest);
    expect(mine.unit).toBe("item");
    expect(mine.shelf).toMatchObject({ name: "Albums", question: "Which do you prefer?", revision: 8, config: { membership: { mode: "frozen" } } });
    expect(mine.share).toBeNull();
    const name = (k: string) => mine.entities.find((e: { key: string }) => e.key === k)?.name;
    expect(mine.events).toHaveLength(8);
    expect(mine.events.map((e: { seq: number }) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(mine.projection.order.map(name)[0]).toBe("Kid A");
    expect(mine.events[5].action.keys.map(name)).toEqual(["Kid A"]);
    expect(JSON.stringify(mine)).not.toContain(a);
    // It is a pile like any other from here on.
    await act(r.body.id, { t: "undo" }, guest);
    expect((await pile(r.body.id, guest)).events.at(-1).action).toEqual({ t: "undo", ref: 8 });
    expect(await pile(source)).toMatchObject({ shelf: { revision: before.shelf.revision }, events: before.events });
    expect((await call("GET", `/api/shelves/${r.body.id}`, { session })).status).toBe(404);
    expect(JSON.stringify((await preview(source)).body)).not.toContain(r.body.id);
  });

  it("is idempotent, and offers the saved pile rather than make another", async () => {
    const { token } = await publish(await importPile());
    const claimId = randomUUID();
    const [one, two] = await Promise.all([claim(token, { claimId }), claim(token, { claimId })]);
    expect([one.status, two.status].sort()).toEqual([200, 201]);
    expect(two.body.id).toBe(one.body.id);
    expect(await savedPile(guestId, token, 1)).toBe(one.body.id);

    const { template } = await live(token);
    const [a, b] = template.entries.map((e) => e.id);
    const more: GuestAction[] = [{ t: "judge", a, b, r: "a" }];
    expect((await claim(token, { claimId, actions: more })).body).toMatchObject({ error: "already_saved", pile: one.body.id });
    const second = randomUUID();
    expect((await claim(token, { claimId: second, actions: more })).body).toMatchObject({ error: "already_saved", pile: one.body.id });
    expect(await count("pile_template_claims")).toBe(1);
    const extra = await claim(token, { claimId: second, actions: more, another: true });
    expect(extra.status).toBe(201);
    expect(extra.body.id).not.toBe(one.body.id);
    expect((await claim(token, { claimId: second, actions: more, another: true })).body.id).toBe(extra.body.id);

    expect((await claim(token, { claimId }, session)).body.error).toBe("claim_conflict");
    expect((await call("POST", `/api/template/${token}/claim`, { body: { claimId, version: 1, actions: [] } })).status).toBe(401);
    // Deleting the pile frees the version again.
    for (const id of [one.body.id, extra.body.id]) await call("DELETE", `/api/shelves/${id}`, { session: guest });
    expect(await savedPile(guestId, token, 1)).toBeNull();
    expect((await claim(token)).status).toBe(201);
  });

  it("saves the version that was ranked, even after a newer one", async () => {
    const id = await importPile();
    const { token, preview: p } = await publish(id);
    const old = (await live(token)).template;
    await publish(id, { removed: [p.items[0].key], title: "Second" });
    const [a, b] = old.entries.map((e) => e.id);
    const v1 = await claim(token, { version: 1, actions: [{ t: "judge", a, b, r: "a" }] });
    expect((await pile(v1.body.id, guest)).entities).toHaveLength(3);
    const v2 = await claim(token, { version: 2 });
    expect(v2.status).toBe(201);
    expect((await pile(v2.body.id, guest)).shelf.name).toBe("Second");
    expect((await claim(token, { version: 3 })).body.error).toBe("invalid_ranking");
  });

  it("rejects forged rankings and leaves nothing behind", async () => {
    const { token } = await publish(await importPile());
    const [a, b, c] = (await live(token)).template.entries.map((e) => e.id);
    const forged: unknown[][] = [
      [{ t: "judge", a, b: "AAAAAAAAAAAA", r: "a" }],
      [{ t: "judge", a, b: a, r: "a" }],
      [{ t: "exclude", keys: [a] }, { t: "judge", a, b, r: "a" }],
      [{ t: "exclude", keys: [a, a] }],
      [{ t: "restore", keys: [a] }],
      [{ t: "undo", ref: 1 }],
      [{ t: "judge", a, b, r: "a" }, { t: "judge", a: b, b: c, r: "a" }, { t: "undo", ref: 1 }],
      [{ t: "tier", keys: [a], tier: "S", before: "AAAAAAAAAAAA" }],
      [{ t: "judge", a: "m:1", b: "m:2", r: "a" }],
      [{ t: "judge", a, b, r: "a", scoped: true }],
      [{ t: "place", keys: [a], position: 1 }],
      [{ t: "tier", keys: [a], tier: "Z", before: null }],
      Array.from({ length: 5001 }, () => ({ t: "skip", a, b })),
    ];
    for (const actions of forged) expect((await claim(token, { actions: actions as GuestAction[] })).status).toBe(422);
    expect(await count("pile_template_claims")).toBe(0);
    expect((await db().query("SELECT 1 FROM shelves WHERE account_id = $1", [guestId])).rows).toHaveLength(0);
    expect((await db().query("SELECT 1 FROM imports WHERE account_id = $1", [guestId])).rows).toHaveLength(0);
  });

  it("knows which items are out after an undo", () => {
    const ids = new Set(["a", "b"]);
    expect(guestActionsValid([{ t: "exclude", keys: ["a"] }, { t: "undo", ref: 1 }, { t: "judge", a: "a", b: "b", r: "tie" }], ids)).toBe(true);
    expect(guestActionsValid([{ t: "exclude", keys: ["a"] }, { t: "restore", keys: ["a"] }, { t: "undo", ref: 2 }, { t: "judge", a: "a", b: "b", r: "a" }], ids)).toBe(false);
  });

  it("two people rank the same 100 items apart from each other", async () => {
    const { token } = await publish(await importPile(Array.from({ length: 100 }, (_, i) => ({ name: `Album ${i}` }))));
    const ids = (await live(token)).template.entries.map((e) => e.id);
    const other = await sessionFor(db(), await seedAccount(db(), { books: [] }));
    const chain = (order: string[]): GuestAction[] => order.slice(1).map((b, i) => ({ t: "judge", a: order[i], b, r: "a" }));
    const [x, y] = await Promise.all([claim(token, { actions: chain(ids) }), claim(token, { actions: chain([...ids].reverse()) }, other)]);
    const names = async (id: string, s: string) => {
      const p = await pile(id, s);
      expect(p.entities).toHaveLength(100);
      return p.projection.order.map((k: string) => p.entities.find((e: { key: string }) => e.key === k).name) as string[];
    };
    const [mine, theirs] = [await names(x.body.id, guest), await names(y.body.id, other)];
    expect(mine).toHaveLength(100);
    // Opposite answers: neither top 10 has anything of the other's. (The middle is close either way.)
    expect(mine.slice(0, 10).filter((n) => theirs.slice(0, 10).includes(n))).toEqual([]);
    await act(x.body.id, { t: "undo" }, guest);
    expect((await pile(y.body.id, other)).events).toHaveLength(99);
  });
});
