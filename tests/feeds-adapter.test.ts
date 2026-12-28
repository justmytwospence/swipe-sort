// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { feedsAdapter, podcastsAdapter } from "@/client/adapters/feeds";
import { parseFeed } from "@/client/feed-xml";
import { emptySelection, readDocument, type ImportDocument } from "@/client/importAdapters";
import { pileOf, readRows } from "./adapter-support";
import { freshDb, seedAccount, sessionFor, testEnv } from "./support";

const TOKEN = "https://private.example/feed?token=s3cr3tT0k3n";
const opml = (extra = "") =>
  new File(
    [`<opml version="2.0"><body><outline text="PRIVATEFOLDER"><outline text="Deep"><outline text="Alpha" title="Alpha" xmlUrl="https://alpha.example/feed"/></outline><outline title="Beta" xmlUrl="https://beta.example/feed"/></outline><outline title="Alpha again" xmlUrl="https://ALPHA.example/feed#top"/><outline title="Broken" xmlUrl="nope"/><outline title="Mine" xmlUrl="${TOKEN}"/>${extra}</body></opml>`],
    "subs.opml",
  );
const rss = (title: string, items: [id: string, title: string, day: string][]) => `<rss version="2.0"><channel><title>${title}</title><link>https://${title.toLowerCase()}.example/</link>${items.map(([id, t, d]) => `<item><guid isPermaLink="false">${id}</guid><title>${t}</title><link>https://x.example/${id}</link><pubDate>${new Date(d).toUTCString()}</pubDate><enclosure url="https://x.example/AUDIO.mp3" length="1" type="audio/mpeg"/></item>`).join("")}</channel></rss>`;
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
    expect(preview.notes[0]).toBe("3 feeds read, 1 listed twice, 1 without a usable address.");
    // A private feed is never offered for looking up.
    const docs = [await readDocument(feedsAdapter, opml())];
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
    expect(rows.map((r) => [r.name, r.subtitle])).toEqual([["One", "Alpha"], ["Two", "Alpha"]]);
    const pile = pileOf(session, "feeds");
    await pile.create(rows);
    await pile.judge();
    const { rows: latest } = await readRows("feeds", [feedFile("Alpha", [["2", "Two", "2026-02-01"], ["3", "Three", "2026-03-01"]])]);
    expect(await pile.update(latest, { keepMissing: true })).toMatchObject({ added: [{ name: "Three" }], removed: [], unchanged: 1 });
    expect((await pile.names()).sort()).toEqual(["One", "Three", "Two"]);
    expect((await pile.get()).events).toHaveLength(1);
    // Without it, what isn't in the file goes.
    expect((await pile.update(latest)).removed).toEqual([{ name: "One", subtitle: "Alpha" }]);
    expect(pile.sent.join()).not.toMatch(/AUDIO|https?:/);
  });

  it("never uses a file name for a feed without a title", async () => {
    const { rows } = await readRows("feeds", [new File([rss("site.example", [["1", "One", "2026-01-01"], ["2", "Two", "2026-02-01"]])], "home-secret.xml")]);
    expect(rows.map((r) => [r.name, r.subtitle])).toEqual([["One", null], ["Two", null]]);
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

  it("gives the same episode the same identity whether its feed was looked up again or not", () => {
    const url = "https://alpha.example/feed";
    const doc = (items: Parameters<typeof rss>[1]): ImportDocument => ({ name: "Alpha", sheet: null, header: false, mapping: {}, data: { feed: parseFeed(rss("Alpha", items), url), url } });
    const ids = (d: ImportDocument) => podcastsAdapter.parse([d], { ...emptySelection(), choices: { kind: "episodes" } }).rows.map((r) => r.identity);
    expect(ids(doc([["2", "Two (fixed title)", "2026-02-01"]]))[0]).toBe(ids(doc([["1", "One", "2026-01-01"], ["2", "Two", "2026-02-01"]]))[1]);
  });
});
