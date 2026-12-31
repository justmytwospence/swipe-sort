// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { feedsAdapter, podcastsAdapter } from "@/client/adapters/feeds";
import { parseFeed } from "@/client/feed-xml";
import { emptySelection, keptSelection, readDocument, type AdapterPreview, type ImportDocument } from "@/client/importAdapters";
import { pileOf, readRows } from "./adapter-support";
import { call, freshDb, seedAccount, sessionFor, testEnv } from "./support";

const TOKEN = "https://private.example/feed?token=s3cr3tT0k3n";
const opml = (extra = "") =>
  new File(
    [`<opml version="2.0"><body><outline text="PRIVATEFOLDER"><outline text="Deep"><outline text="Alpha" title="Alpha" xmlUrl="https://alpha.example/feed"/></outline><outline title="Beta" xmlUrl="https://beta.example/feed"/></outline><outline title="Alpha again" xmlUrl="https://ALPHA.example/feed#top"/><outline title="Broken" xmlUrl="nope"/><outline title="Mine" xmlUrl="${TOKEN}"/>${extra}</body></opml>`],
    "subs.opml",
  );
const rss = (title: string, items: [id: string, title: string, day: string][]) => `<rss version="2.0"><channel><title>${title}</title><link>https://${title.toLowerCase()}.example/</link>${items.map(([id, t, d]) => `<item><guid isPermaLink="false">${id}</guid><title>${t}</title><link>https://x.example/${id}</link><pubDate>${new Date(d).toUTCString()}</pubDate><enclosure url="https://x.example/AUDIO.mp3" length="1" type="audio/mpeg"/></item>`).join("")}</channel></rss>`;
const webDoc = (url: string, text: string): ImportDocument => {
  const feed = parseFeed(text, url);
  return { name: feed.title ?? "", sheet: null, header: false, mapping: {}, data: { feed, url } };
};
const feedFile = (title: string, items: Parameters<typeof rss>[1]) => new File([rss(title, items)], `${title}.xml`);

describe("feeds and podcasts", () => {
  let session: string;
  beforeEach(async () => {
    testEnv();
    const base = await freshDb();
    session = await sessionFor(base, await seedAccount(base));
  });

  it("imports a messy OPML with a summary of what was left out, and no address or folder leaves", async () => {
    const { rows, preview } = await readRows("feeds", [opml()]);
    expect(rows.map((r) => r.name).sort()).toEqual(["Alpha", "Beta", "Mine"]);
    expect(preview.notes[0]).toMatch(/^1 address looks private/);
    // A private feed is never offered for looking up.
    const docs = [await readDocument(feedsAdapter, opml())];
    expect(feedsAdapter.remote!.summary(docs, 0)).toBe("3 feeds listed, 1 listed twice, 1 without a usable address, 0 read, 0 failed.");
    expect(feedsAdapter.remote!.list(docs).map((f) => f.label)).toEqual(["Alpha", "Beta"]);
    const pile = pileOf(session, "feeds");
    await pile.create(rows);
    await pile.judge();
    const next = await readRows("feeds", [opml('<outline title="Gamma" xmlUrl="https://gamma.example/feed"/>')]);
    expect(await pile.update(next.rows)).toMatchObject({ added: [{ name: "Gamma" }], removed: [], unchanged: 3 });
    expect((await pile.get()).events).toHaveLength(1);
    expect(pile.sent.join()).not.toMatch(/example|s3cr3t|FOLDER|Deep/);
  });

  it("ranks articles apart from feeds, and adds new ones without losing those the feed dropped", async () => {
    const old = feedFile("Alpha", [["1", "One", "2026-01-01"], ["2", "Two", "2026-02-01"]]);
    const { rows, preview } = await readRows("feeds", [old]);
    expect(preview.choices[0].value).toBe("articles");
    expect(rows.map((r) => [r.name, r.subtitle])).toEqual([["One", "Alpha · Jan 1, 2026"], ["Two", "Alpha · Feb 1, 2026"]]);
    const pile = pileOf(session, "feeds");
    await pile.create(rows);
    await pile.judge();
    const { rows: latest } = await readRows("feeds", [feedFile("Alpha", [["2", "Two", "2026-02-01"], ["3", "Three", "2026-03-01"]])]);
    expect(await pile.update(latest, { keepMissing: true })).toMatchObject({ added: [{ name: "Three" }], removed: [], unchanged: 1 });
    expect((await pile.names()).sort()).toEqual(["One", "Three", "Two"]);
    expect((await pile.get()).events).toHaveLength(1);
    // Without it, what isn't in the file goes.
    expect((await pile.update(latest)).removed).toEqual([{ name: "One", subtitle: "Alpha · Jan 1, 2026" }]);
    // The links to the originals go along, for you alone; the feed's own address doesn't.
    expect((await pile.get()).items.map((i: { originalUrl?: string }) => i.originalUrl).sort()).toEqual(["https://x.example/1", "https://x.example/2", "https://x.example/3"]);
    expect(pile.sent.join()).not.toMatch(/AUDIO|alpha\.example/);
  });

  it("shows who wrote an article and when, and links only to a page anyone can open", () => {
    const entry = (id: string, inner: string) => `<entry><id>${id}</id><title>${id}</title>${inner}</entry>`;
    const link = (href: string) => `<link href="${href.replace(/&/g, "&amp;")}"/>`;
    const text = `<feed xmlns="http://www.w3.org/2005/Atom"><title>${"Long ".repeat(37)}</title><author><name>Jane</name></author>${entry("a", `<published>2026-03-04T23:30:00Z</published>${link("https://x.example/a?utm_source=rss&id=1")}`)}${entry("b", `<updated>2026-03-04T00:00:00Z</updated>${link("https://x.example/b?token=abc")}`)}</feed>`;
    const { rows } = feedsAdapter.parse([webDoc("https://long.example/feed", text)], emptySelection());
    expect(rows[0].subtitle).toMatch(/^Long Long .* · Mar 4, 2026$/);
    expect(rows[0].subtitle!.length).toBeLessThanOrEqual(200);
    expect(rows[0].details).toEqual({ originalUrl: "https://x.example/a?id=1" });
    // When it last changed isn't when it was published; the filter still has it.
    expect(rows[1].subtitle).toMatch(/ · Jane$/);
    expect([rows[1].facets.date, rows[1].details]).toEqual(["2026-03-04", undefined]);
  });

  it("adds to the pile of a feed that has moved on completely, and of no other", async () => {
    const at = (title: string, ...items: [string, string, string][]) => feedsAdapter.parse([webDoc(`https://${title.toLowerCase()}.example/feed`, rss(title, items))], emptySelection());
    const first = at("Alpha", ["1", "One", "2026-01-01"], ["2", "Two", "2026-02-01"]);
    expect(first.sources).toEqual(["https://alpha.example/feed"]);
    const kept = keptSelection(emptySelection(), first);
    const pile = pileOf(session, "feeds");
    await pile.create(first.rows);
    await pile.judge();
    const next = at("Alpha", ["8", "Eight", "2026-08-01"], ["9", "Nine", "2026-09-01"]);
    const known = (p: AdapterPreview) => p.sources!.some((s) => kept.sources!.includes(s));
    expect([known(next), known(at("Beta", ["1", "One", "2026-01-01"]))]).toEqual([true, false]);
    expect(await pile.update(next.rows, { keepMissing: true, sameSource: true })).toMatchObject({ added: [{ name: "Eight" }, { name: "Nine" }], removed: [], unchanged: 0 });
    expect((await pile.names()).sort()).toEqual(["Eight", "Nine", "One", "Two"]);
    expect((await pile.get()).events).toHaveLength(1);
    expect(pile.sent.join()).not.toContain("alpha.example");
    // Ranking the feeds themselves says nothing about which feed was read.
    expect(feedsAdapter.parse([webDoc("https://alpha.example/feed", rss("Alpha", []))], { ...emptySelection(), choices: { kind: "feeds" } }).sources).toBeUndefined();
  });

  it("reads a list of saved articles, which are a feed's only by their address", async () => {
    const list = (...rows: string[]) => new File([`Title,URL,Publication,Author,Published\n${rows.join("\n")}\n`], "saved.csv");
    const saved = list(
      "On Walking,https://essays.example/walking?utm_source=app,Essays,Jane,2026-03-04",
      "On walking (again),https://essays.example/walking#top,Essays,,",
      'Same Title,,Essays,Ann,"Mar 5, 2026"',
      "Same Title,,Other,,yesterday",
      ",,Essays,,",
      "One,https://x.example/1,,,",
      "Two,https://y.example/2,Alpha,,",
      "Private,https://essays.example/p?token=abc,Essays,,",
    );
    const { rows, preview } = await readRows("feeds", [saved]);
    expect(rows.map((r) => [r.name, r.subtitle, r.details?.originalUrl])).toEqual([
      ["On Walking", "Essays · Jane · Mar 4, 2026", "https://essays.example/walking"],
      ["Same Title", "Essays · Ann · Mar 5, 2026", undefined],
      ["Same Title", "Other", undefined],
      ["One", null, "https://x.example/1"],
      ["Two", "Alpha", "https://y.example/2"],
      ["Private", "Essays", undefined],
    ]);
    expect(preview.notes).toEqual(["Skipped rows without a usable title or link: 1", "Repeated articles merged: 1", "Dates that couldn't be read: 1"]);
    const pile = pileOf(session, "feeds");
    await pile.create(rows);
    expect(await pile.update((await readRows("feeds", [list("On Walking,https://essays.example/walking,Essays,Jane,2026-03-04", "New,https://essays.example/new,Essays,,")])).rows, { keepMissing: true })).toMatchObject({ added: [{ name: "New" }], unchanged: 1 });
    expect(pile.sent.join()).not.toMatch(/token|utm_/);

    // Same address: one item, the feed's, as it already is in a pile. Same title: two.
    const feed = feedFile("Alpha", [["1", "One, as published", "2026-01-01"], ["2", "Two", "2026-02-01"]]);
    const alone = await readRows("feeds", [feed]);
    const both = await readRows("feeds", [saved, feed]);
    expect(both.rows.map((r) => r.name)).toEqual(["One, as published", "Two", "On Walking", "Same Title", "Same Title", "Two", "Private"]);
    expect(both.rows.slice(0, 2)).toEqual(alone.rows);
    expect(both.preview.notes).toContain("Saved articles that are also in a feed, counted once: 1");
    expect(new Set(both.rows.map((r) => r.identity)).size).toBe(7);
    await expect(readRows("feeds", [new File(["x"], "notes.pdf")])).rejects.toThrow("Choose an .opml");
  });

  it("never uses a file name for a feed without a title", async () => {
    const { rows } = await readRows("feeds", [new File([rss("site.example", [["1", "One", "2026-01-01"], ["2", "Two", "2026-02-01"]])], "home-secret.xml")]);
    expect(rows.map((r) => [r.name, r.subtitle])).toEqual([["One", "Jan 1, 2026"], ["Two", "Feb 1, 2026"]]);
  });

  it("ranks shows from subscriptions alone, claiming nothing about listening", async () => {
    const { rows, preview } = await readRows("podcasts", [opml()]);
    expect(preview.choices[0].value).toBe("shows");
    expect(rows).toHaveLength(3);
    expect(rows.some((r) => "status" in r.facets)).toBe(false);
  });

  it("joins a feed's episodes with your history, where unknown isn't unplayed", async () => {
    const history = new File(["Podcast,Episode,Status,Date\nAlpha,One,played,2026-05-01\nAlpha,Old one,unplayed,\nBeta,Else,,\n"], "history.csv");
    const files = [history, feedFile("Alpha", [["1", "One", "2026-01-01"], ["2", "Two", "2026-02-01"]])];
    const names = async (filters: Record<string, unknown>) => (await readRows("podcasts", files, { choices: { kind: "episodes" }, filters } as never)).rows.map((r) => r.name).sort();
    expect(await names({})).toEqual(["Else", "Old one", "One", "Two"]);
    expect(await names({ status: ["played"] })).toEqual(["One"]);
    expect(await names({ status: ["unplayed"] })).toEqual(["Old one"]);
    expect(await names({ status: ["unknown"] })).toEqual(["Else", "Two"]);
    expect(await names({ show: ["Alpha"], published: { min: "2026-01-15" } })).toEqual(["Two"]);
    expect(await names({ listened: { min: "2026-04-01", max: "2026-06-01" } })).toEqual(["One"]);
    const { rows: shows } = await readRows("podcasts", files, { choices: { kind: "shows" } });
    expect(shows.map((r) => r.name).sort()).toEqual(["Alpha", "Beta"]);
  });

  const ITUNES = 'xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"';
  /** `[guid, title, day, seconds, art]` */
  const show = (title: string, art: string | null, ...items: [string, string, string, number?, string?][]) =>
    `<rss version="2.0" ${ITUNES}><channel><title>${title}</title>${art ? `<itunes:image href="${art}"/>` : ""}${items.map(([id, t, d, s, a]) => `<item><guid isPermaLink="false">${id}</guid><title>${t}</title><pubDate>${new Date(d).toUTCString()}</pubDate>${s ? `<itunes:duration>${s}</itunes:duration>` : ""}${a ? `<itunes:image href="${a}"/>` : ""}</item>`).join("")}</channel></rss>`;
  const listen = async (...rows: string[]) => readDocument(podcastsAdapter, new File([`Podcast,Episode,Status,Date,Duration\n${rows.join("\n")}\n`], "history.csv"));
  const pods = (docs: ImportDocument[], kind: "shows" | "episodes") => podcastsAdapter.parse(docs, { ...emptySelection(), choices: { kind } });

  it("gives a show its art once its feed is read, and stays the show your list named", async () => {
    const list = await readDocument(podcastsAdapter, opml());
    const before = pods([list], "shows").rows;
    expect(before.every((r) => r.imageUrl == null)).toBe(true);
    const read = webDoc("https://alpha.example/feed", show("The Alpha Show", "https://cdn.example/alpha.jpg"));
    const after = pods([list, read], "shows").rows;
    expect(after.map((r) => [r.identity, r.name, r.imageUrl])).toEqual(before.map((r) => [r.identity, r.name, r.name === "Alpha" ? "https://cdn.example/alpha.jpg" : undefined]));
    // One you only read is known by its title, and two of a title share no art.
    const alone = pods([webDoc("https://c.example/feed", show("Gamma", "https://cdn.example/c.jpg")), webDoc("https://d.example/feed", show("Delta", "https://cdn.example/d.jpg")), webDoc("https://e.example/feed", show("Delta", "https://cdn.example/e.jpg"))], "shows").rows;
    expect(alone.map((r) => [r.identity, r.imageUrl])).toEqual([["show:gamma", "https://cdn.example/c.jpg"], ["show:delta", undefined]]);
  });

  it("shows an episode's art, date and length, and never when you listened", async () => {
    const feed = webDoc("https://alpha.example/feed", show("Alpha", "https://cdn.example/alpha.jpg", ["1", "One", "2026-03-04", 2520, "https://cdn.example/one.jpg"], ["2", "Two", "2026-03-05"], ["3", "Three", "2026-03-06", 20]));
    const { rows } = pods([feed, await listen("Alpha,Two,played,2031-12-30,1:01:00", "Alpha,Gone,,2031-12-31,600", "Other,Else,,2031-12-31,")], "episodes");
    expect(rows.map((r) => [r.name, r.subtitle, r.imageUrl])).toEqual([
      ["One", "Alpha · Mar 4, 2026 · 42 min", "https://cdn.example/one.jpg"],
      ["Two", "Alpha · Mar 5, 2026 · 61 min", "https://cdn.example/alpha.jpg"],
      ["Three", "Alpha · Mar 6, 2026 · 1 min", "https://cdn.example/alpha.jpg"],
      ["Gone", "Alpha · 10 min", "https://cdn.example/alpha.jpg"],
      ["Else", "Other", undefined],
    ]);
    expect(rows.map((r) => [r.facets.status, r.facets.listened])).toEqual([["unknown", null], ["played", "2031-12-30"], ["unknown", null], ["unknown", "2031-12-31"], ["unknown", "2031-12-31"]]);
    const pile = pileOf(session, "podcasts");
    await pile.create(rows);
    expect(pile.sent.join()).not.toMatch(/2031|alpha\.example|played/);
    const items = (await pile.get()).items as { title: string; image: { url: string } | null }[];
    expect(items.find((i) => i.title === "One")!.image!.url).toBe("https://cdn.example/one.jpg");
    const share = await call("POST", `/api/shelves/${pile.id()}/share/preview`, { session, body: { title: "T", showQuestion: false, scope: { kind: "tiers" }, includeNonPublic: false } });
    expect(share.status).toBe(200);
    expect(JSON.stringify(share.body)).not.toContain("cdn.example");
  });

  it("matches your listening only to the one episode it can mean", async () => {
    const reruns = webDoc("https://alpha.example/feed", show("Alpha", null, ["1", "Best of", "2024-01-01"], ["2", "Best of", "2025-01-01"], ["3", "Café", "2025-02-01"], ["4", "Once", "2025-03-01"]));
    const other = webDoc("https://beta.example/feed", show("Beta", null, ["1", "Best of", "2025-01-01"]));
    const { rows, notes } = pods([reruns, other, await listen("Alpha,Best of,played,,", "Alpha,Café,played,,", "Alpha,Cafe,partial,,", "Alpha,Once,partial,,", "Beta,Best of,played,,"), await listen("Alpha,Once,played,,", "Alpha,Once,unplayed,,")], "episodes");
    expect(rows.map((r) => [r.name, r.facets.published, r.facets.status, !!r.flag])).toEqual([
      ["Best of", "2024-01-01", "unknown", false],
      ["Best of", "2025-01-01", "unknown", false],
      ["Café", "2025-02-01", "unknown", false],
      ["Once", "2025-03-01", "played", false],
      ["Best of", "2025-01-01", "played", false],
      ["Best of", null, "played", true],
      ["Café", null, "played", true],
      ["Cafe", null, "partial", true],
    ]);
    expect(notes).toContain("Listened episodes whose title fits more than one, left apart: 3");
    expect(new Set(rows.map((r) => r.identity)).size).toBe(rows.length);
    // The same feed at another address, say a saved copy, adds no episodes.
    const copy = webDoc("https://old.example/alpha", show("Alpha", null, ["1", "Best of", "2024-01-01"], ["5", "New", "2025-04-01"]));
    expect(pods([reruns, copy], "episodes").rows.map((r) => r.name)).toEqual(["Best of", "Best of", "Café", "Once", "New"]);
    // What a pile already has keeps its identity: the feed's own id.
    expect(rows[0].identity).toBe(`item:${JSON.stringify(["https://alpha.example/feed", "1"])}`);
    expect(rows[5].identity).toBe(`heard:${JSON.stringify(["alpha", "best of"])}`);
  });

  it("gives the same episode the same identity whether its feed was looked up again or not", () => {
    const url = "https://alpha.example/feed";
    const doc = (items: Parameters<typeof rss>[1]) => webDoc(url, rss("Alpha", items));
    const ids = (d: ImportDocument) => podcastsAdapter.parse([d], { ...emptySelection(), choices: { kind: "episodes" } }).rows.map((r) => r.identity);
    expect(ids(doc([["2", "Two (fixed title)", "2026-02-01"]]))[0]).toBe(ids(doc([["1", "One", "2026-01-01"], ["2", "Two", "2026-02-01"]]))[1]);
  });
});
