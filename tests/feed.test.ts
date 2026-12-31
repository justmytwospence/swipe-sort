import { describe, expect, it } from "vitest";
import { canonicalFeedUrl, durationSeconds, feedDate, hasFeedToken, safeText, withoutProse } from "@/domain/feed";

describe("feed URLs", () => {
  it("normalizes scheme, host, port and fragment but keeps path, query and protocol", () => {
    expect(canonicalFeedUrl(" HTTPS://Feeds.Example.COM:443/A/Feed.xml?b=2&a=1#top ")).toBe("https://feeds.example.com/A/Feed.xml?b=2&a=1");
    expect(canonicalFeedUrl("http://example.com:80")).toBe("http://example.com/");
    expect(canonicalFeedUrl("http://example.com:8080/f")).toBe("http://example.com:8080/f");
    expect(canonicalFeedUrl("http://example.com/f/")).not.toBe(canonicalFeedUrl("https://example.com/f"));
  });

  it("rejects other schemes, credentials and junk", () => {
    for (const bad of ["", "example.com/feed", "ftp://example.com/f", "javascript:alert(1)", "https://user:[REDACTED]@example.com/f", "https://user@example.com/f", "https://exa mple.com/", "not a url"])
      expect(canonicalFeedUrl(bad)).toBeNull();
  });

  it("guesses which URLs are private", () => {
    for (const url of [
      "https://user:[REDACTED]@example.com/f",
      "https://example.com/rss?auth=abc",
      "https://example.com/rss?token=abc",
      "https://example.com/rss?api_key=abc",
      "https://example.com/rss?memberId=7",
      "https://example.com/private/9f8b7c6d5e4f3a2b1c0d/rss",
      "https://example.com/feed/123e4567-e89b-12d3-a456-426614174000.rss",
      "https://example.com/content/aB3x-Qz9_kLm2-Pq7Rs.rss",
      "https://example.com/rss?u=Zk39dLq0PmXa81TbQw",
      "not a url",
    ])
      expect(hasFeedToken(url), url).toBe(true);
    for (const url of [
      "https://example.com/feed.xml",
      "https://example.com/the-very-long-running-show-about-nothing/rss",
      "https://example.com/The-Daily-Show-2024-Feed.xml",
      "https://example.com/podcasts/1234567890/episodes?format=rss&page=2",
      "https://example.com/?author=jane&keyword=books",
      "https://example.com/%D0%BF%D0%BE%D0%B4%D0%BA%D0%B0%D1%81%D1%82/rss",
    ])
      expect(hasFeedToken(url), url).toBe(false);
  });
});

describe("feed values", () => {
  it("keeps URLs and email addresses out of publishable text", () => {
    for (const bad of ["", "  ", "https://example.com/f", "example.com", "feeds.example.com/rss?k=1", "Show (for jane@example.com)", "Mirror of example.com/private/abc", "see www.example.com"])
      expect(safeText(bad), bad).toBeNull();
    expect(safeText(" A \n\t Show: Vol. 2 ")).toBe("A Show: Vol. 2");
    expect(safeText("x".repeat(500))).toHaveLength(200);
    expect(safeText(`${"x".repeat(199)}\u{1F600}`)).toHaveLength(199);
  });

  it("reads unambiguous dates and durations", () => {
    expect(feedDate("Tue, 05 Mar 2024 10:00:00 GMT")).toBe("2024-03-05T10:00:00.000Z");
    expect(feedDate("2024-03-05")).toBe("2024-03-05T00:00:00.000Z");
    expect([feedDate("Mar 5, 2024"), feedDate("5 March 2024")]).toEqual(["2024-03-05T00:00:00.000Z", "2024-03-05T00:00:00.000Z"]);
    expect(feedDate("03/05/2024")).toBeNull();
    expect(feedDate("yesterday")).toBeNull();
    expect(durationSeconds("754")).toBe(754);
    expect(durationSeconds("12:34")).toBe(754);
    expect(durationSeconds("1:02:03")).toBe(3723);
    expect(durationSeconds("1:75:00")).toBeNull();
    expect(durationSeconds("about an hour")).toBeNull();
    expect(durationSeconds("-5")).toBeNull();
  });
});

describe("withoutProse", () => {
  it("empties only text it can close, and leaves the rest as it was", () => {
    expect(withoutProse('<item><title>A</title><summary type="html">a &lt;b&gt;</summary><itunes:summary>c</itunes:summary></item>')).toBe('<item><title>A</title><summary type="html"></summary><itunes:summary></itunes:summary></item>');
    for (const kept of ['<content type="xhtml"><div>x</div></content>', "<description/><title>b</title>", "<description>never closed", "<description><![CDATA[never closed", "<contents>x</contents>", "<media:description>x</media:description>"]) expect(withoutProse(kept)).toBe(kept);
    expect(withoutProse("<description>a<![CDATA[</description>]]>b<![CDATA[c]]></description><guid>1</guid>")).toBe("<description></description><guid>1</guid>");
  });
});
