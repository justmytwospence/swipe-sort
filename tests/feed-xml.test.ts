// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { parseFeed } from "@/client/feed-xml";
import { ImportFileError } from "@/client/import";

const rss = (items: string, head = "<title>Show</title>") =>
  `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel>${head}${items}</channel></rss>`;
const item = (inner: string) => `<item>${inner}</item>`;

describe("RSS", () => {
  it("reads metadata only, never content or enclosures", () => {
    const feed = parseFeed(
      rss(
        item(`<title>One</title><guid isPermaLink="false">g1</guid><link>https://example.com/1#notes</link>
          <author>jane@example.com (Jane Doe)</author><pubDate>Tue, 05 Mar 2024 10:00:00 GMT</pubDate><itunes:duration>1:02:03</itunes:duration>
          <description>SECRET-BODY</description><content:encoded><![CDATA[<!DOCTYPE html><p>SECRET-HTML</p>]]></content:encoded>
          <enclosure url="https://cdn.example.com/SECRET-AUDIO.mp3" type="audio/mpeg" length="1"/>`),
      ),
      "https://example.com/feed",
    );
    expect(feed).toEqual({
      scope: "https://example.com/feed",
      title: "Show",
      items: [
        {
          identity: JSON.stringify(["https://example.com/feed", "g1"]),
          name: "One",
          subtitle: "Jane Doe",
          facets: { date: "2024-03-05T10:00:00.000Z", link: "https://example.com/1#notes", duration: 3723 },
        },
      ],
      duplicates: 0,
      skipped: 0,
      warnings: [],
    });
    expect(JSON.stringify(feed)).not.toMatch(/SECRET/);
  });

  it("takes art that anyone can load, the show's and an episode's own", () => {
    const art = (url: string) => `<itunes:image href="${url}"/>`;
    const plain = (url: string) => `<image><title>x</title><url>${url}</url></image>`;
    const of = (head: string, ep = "") => {
      const feed = parseFeed(rss(item(`<guid>1</guid>${ep}`), `<title>Show</title>${head}`), null);
      return [feed.image, feed.items[0].facets.image];
    };
    const path = "https://cdn.example.com/0b1c2d3e-0b1c-2d3e-4f50-0b1c2d3e4f50/art.jpg";
    expect(of(art(`${path}?w=3000`) + plain("https://cdn.example.com/b.png"), art("https://cdn.example.com/e.jpg"))).toEqual([`${path}?w=3000`, "https://cdn.example.com/e.jpg"]);
    expect(of(plain("https://cdn.example.com/b.png"))).toEqual(["https://cdn.example.com/b.png", undefined]);
    // Not over http, not relative, and not what a parameter makes one listener's.
    expect(of(art("http://cdn.example.com/a.jpg") + plain("https://cdn.example.com/b.png"), art("/e.jpg"))).toEqual(["https://cdn.example.com/b.png", undefined]);
    expect(of(art("https://cdn.example.com/a.jpg?token-hash=abc"), art("https://u:p@cdn.example.com/a.jpg"))).toEqual([undefined, undefined]);
  });

  it("scopes a reused GUID to its feed", () => {
    const xml = rss(item("<title>Trailer</title><guid>1</guid>"));
    const a = parseFeed(xml, "https://a.example.com/feed").items[0];
    const b = parseFeed(xml, "https://b.example.com/feed").items[0];
    expect(a.identity).not.toBe(b.identity);
    expect(parseFeed(xml, "HTTPS://A.example.com:443/feed#x").items[0].identity).toBe(a.identity);
  });

  it("falls back to the canonical link, merges repeats and skips what has no identity", () => {
    const feed = parseFeed(
      rss(
        [
          item("<title>A</title><link>HTTPS://Example.com:443/a#1</link>"),
          item("<title>A again</title><link>https://example.com/a#2</link>"),
          item("<title>Permalink</title><guid>https://example.com/p</guid>"),
          item("<title>Nothing</title>"),
          item('<title>Bad link</title><link>https://u:p@example.com/x</link>'),
          item('<guid isPermaLink="false">https://example.com/opaque</guid><dc:creator>someone@example.com</dc:creator>'),
        ].join(""),
      ),
      "https://example.com/feed",
    );
    expect(feed.items.map((i) => [i.name, i.facets.link])).toEqual([
      ["A", "https://example.com/a#1"],
      ["Permalink", "https://example.com/p"],
      [null, null],
    ]);
    expect(feed.items[0].identity).toBe("https://example.com/a");
    expect(feed.items[2].subtitle).toBeNull();
    expect(feed.duplicates).toBe(1);
    expect(feed.skipped).toBe(2);
    expect(feed.warnings).toEqual(["Skipped items without an id or link: 2", "Repeats with a different title, only the first kept: 1", "Items without a usable title: 1"]);
  });

  it("scopes by the feed's own address when none is given, and says when it can't", () => {
    const one = item("<title>One</title><guid isPermaLink='false'>g</guid>");
    expect(parseFeed(rss(one, "<title>S</title><link>https://example.com/show</link>"), null).items[0].identity).toBe(JSON.stringify(["https://example.com/show", "g"]));
    expect(parseFeed(rss(one), null).warnings[0]).toMatch(/doesn't give its address/);
  });
});

describe("Atom", () => {
  const atom = `<feed xmlns="http://www.w3.org/2005/Atom">
    <title type="html">&lt;b&gt;Blog&lt;/b&gt; &amp;amp; Notes</title><id>urn:blog</id><author><name>Feed Author</name></author>
    <entry><title>First</title><id>urn:1</id><published>2024-01-02T03:04:05+01:00</published><updated>2024-02-01T00:00:00Z</updated>
      <link rel="enclosure" href="https://cdn.example.com/SECRET.mp3"/><link rel="alternate" href="/posts/1"/>
      <content type="html">SECRET</content><author><name>Jane</name></author></entry>
    <entry><title>Second</title><id>urn:2</id><updated>2024-02-01T00:00:00Z</updated></entry>
  </feed>`;

  it("reads ids, alternate links, authors and dates", () => {
    const feed = parseFeed(atom, "https://blog.example.com/atom.xml");
    expect(feed.title).toBe("Blog & Notes");
    expect(feed.items).toEqual([
      {
        identity: JSON.stringify(["https://blog.example.com/atom.xml", "urn:1"]),
        name: "First",
        subtitle: "Jane",
        facets: { date: "2024-01-02T02:04:05.000Z", link: "https://blog.example.com/posts/1", duration: null },
      },
      { identity: JSON.stringify(["https://blog.example.com/atom.xml", "urn:2"]), name: "Second", subtitle: "Feed Author", facets: { date: "2024-02-01T00:00:00.000Z", updated: true, link: null, duration: null } },
    ]);
    expect(JSON.stringify(feed)).not.toMatch(/SECRET/);
  });
});

describe("feed limits", () => {
  it("refuses DOCTYPEs, malformed XML, other documents and oversized input without quoting it", () => {
    for (const bad of [
      `<?xml version="1.0"?><!-- c --> <!DOCTYPE rss [<!ENTITY a "PRIVATE">]><rss><channel/></rss>`,
      "<rss><channel><title>PRIVATE</channel></rss>",
      "<html><body>PRIVATE</body></html>",
      "<feed><title>PRIVATE</title></feed>",
      rss("", `<title>${"x".repeat(5 * 1024 * 1024)}</title>`),
      rss(`${"<a>".repeat(64)}${"</a>".repeat(64)}`),
      rss(item("<guid>1</guid>").repeat(5001)),
    ]) {
      let error: unknown;
      try {
        parseFeed(bad, null);
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(ImportFileError);
      expect((error as Error).message).not.toMatch(/PRIVATE/);
    }
  });
});
