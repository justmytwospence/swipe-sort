// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { parseOpml } from "@/client/opml";

const opml = (body: string) => `<?xml version="1.0" encoding="UTF-8"?><opml version="2.0"><head><title>Subs</title></head><body>${body}</body></opml>`;
const feed = (url: string, title?: string) => `<outline type="rss" xmlUrl="${url}"${title == null ? "" : ` text="${title}"`}/>`;
const folder = (name: string, inner: string) => `<outline text="${name}">${inner}</outline>`;

describe("OPML", () => {
  it("merges canonical duplicates, keeping every folder path, around a broken entry", () => {
    const out = parseOpml(
      opml(
        [
          folder("Tech", folder("Daily", feed("https://example.com/a.xml", "Alpha")) + feed("not a url", "Broken")),
          folder("Favourites", feed("HTTPS://Example.com:443/a.xml#x", "Alpha!")),
          feed("https://example.com/a.xml"),
          folder("Tech", folder("Daily", feed("https://example.com/a.xml", "Alpha"))),
          '<outline type="rss" text="No address"/>',
          folder("Empty", ""),
          '<outline text="B" xmlURL="http://example.com/b.xml"/>',
        ].join(""),
      ),
    );
    expect(out.feeds).toEqual([
      { identity: "https://example.com/a.xml", name: "Alpha", subtitle: null, facets: { folders: [["Tech", "Daily"], ["Favourites"]], tokenized: false } },
      { identity: "http://example.com/b.xml", name: "B", subtitle: null, facets: { folders: [], tokenized: false } },
    ]);
    expect(out.duplicates).toBe(3);
    expect(out.skipped).toBe(2);
    expect(out.warnings).toEqual([
      "Skipped entries without a usable feed address: 2",
      "Repeated feed addresses merged: 3",
      "Feeds listed under different titles, first kept: 1",
    ]);
  });

  it("keeps the same title on two feeds apart", () => {
    const out = parseOpml(opml(feed("https://a.example.com/f", "News") + feed("https://b.example.com/f", "News")));
    expect(out.feeds).toHaveLength(2);
    expect(out.warnings).toEqual(["Feeds sharing a title with another, kept apart: 1"]);
  });

  it("flags tokenized feeds and never names a feed after its URL or host", () => {
    const out = parseOpml(
      opml(
        folder(
          "SECRET-FOLDER",
          feed("https://example.com/rss?auth=SECRET-TOKEN", "https://example.com/rss?auth=SECRET-TOKEN") +
            feed("https://plain.example.com/f", "plain.example.com") +
            feed("https://example.com/c") +
            '<outline type="rss" text="https://example.com/x" title="Real" xmlUrl="https://example.com/d"/>' +
            feed("https://user:[REDACTED]@example.com/e", "SECRET-NAME"),
        ),
      ),
    );
    expect(out.feeds.map((f) => [f.name, f.facets.tokenized])).toEqual([
      [null, true],
      [null, false],
      [null, false],
      ["Real", false],
    ]);
    expect(out.skipped).toBe(1);
    expect(out.warnings).toContain("Feeds without a usable title: 3");
    expect(out.warnings.join()).not.toMatch(/SECRET|example/);
    expect(out.feeds.map((f) => `${f.name}${f.subtitle}`).join()).not.toMatch(/SECRET|example/);
  });

  it("bounds names", () => {
    expect(parseOpml(opml(feed("https://example.com/f", "n".repeat(500)))).feeds[0].name).toHaveLength(200);
  });

  it("refuses DOCTYPEs, bad XML and other documents without quoting them", () => {
    expect(() => parseOpml(`<!DOCTYPE opml SYSTEM "http://example.com/PRIVATE.dtd"><opml><body/></opml>`)).toThrow(/^Files with a DOCTYPE can't be read\.$/);
    expect(() => parseOpml(opml('<outline text="PRIVATE">'))).toThrow(/^This file isn't valid XML\.$/);
    expect(() => parseOpml("<rss><channel/></rss>")).toThrow(/OPML/);
    expect(() => parseOpml("plain text")).toThrow(/valid XML/);
  });

  it("enforces the size, feed and nesting limits", () => {
    const feeds = (n: number) => opml(Array.from({ length: n }, (_, i) => feed(`https://example.com/${i}`)).join(""));
    expect(parseOpml(feeds(5000)).feeds).toHaveLength(5000);
    expect(() => parseOpml(feeds(5001))).toThrow(/more than 5,000 feeds/);
    expect(() => parseOpml(opml(`<!--${"é".repeat(3 * 1024 * 1024)}-->`))).toThrow(/larger than 5 MB/);
    // opml and body are two levels of the 64.
    const nested = (n: number) => opml('<outline text="f">'.repeat(n) + "</outline>".repeat(n));
    expect(parseOpml(nested(62)).feeds).toEqual([]);
    expect(() => parseOpml(nested(63))).toThrow(/nested too deeply/);
  });
});
