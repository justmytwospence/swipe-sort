// @vitest-environment jsdom
// Looking a feed up again: what is kept on this device, for whom and how long, and what is sent.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { feedsAdapter } from "@/client/adapters/feeds";
import { keepFeed, keptFeed, MAX_KEPT_AGE, MAX_KEPT_FEEDS } from "@/client/feedCache";
import type { ParsedFeed } from "@/client/feed-xml";
import { emptySelection } from "@/client/importAdapters";
import { forgetAccount } from "@/client/pending";

const me = vi.hoisted(() => ({ id: "me" as string | null }));
vi.mock("@/client/library", () => ({ currentMe: () => (me.id ? { account: { id: me.id } } : null) }));

const URL_ = "https://alpha.example/feed";
const xml = (...titles: string[]) => `<rss version="2.0"><channel><title>Alpha</title>${titles.map((t) => `<item><guid isPermaLink="false">${t}</guid><title>${t}</title><description>BODY</description></item>`).join("")}</channel></rss>`;

let sent: unknown[];
let answers: object[];
beforeEach(async () => {
  me.id = "me";
  sent = [];
  answers = [];
  await forgetAccount();
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify(answers.shift()), { headers: { "Content-Type": "application/json" } });
  });
});
afterEach(() => void vi.unstubAllGlobals());

const read = async (url = URL_) => {
  const d = await feedsAdapter.remote!.read(url);
  return { source: d.source, titles: feedsAdapter.parse([d], emptySelection()).rows.map((r) => r.name) };
};
const since = { etag: '"v1"', lastModified: "Tue, 05 Mar 2024 10:00:00 GMT", url: "https://cdn.example/alpha" };

it("asks only whether the feed changed, and then uses what it read before", async () => {
  answers = [{ text: xml("One", "Two"), ...since }, { notModified: true }, { text: xml("Three"), etag: '"v2"' }, { notModified: true }];
  expect(await read("HTTPS://Alpha.example/feed#x")).toEqual({ source: URL_, titles: ["One", "Two"] });
  expect((await read()).titles).toEqual(["One", "Two"]);
  expect((await read()).titles).toEqual(["Three"]);
  expect((await read()).titles).toEqual(["Three"]);
  expect(sent).toEqual([{ url: URL_ }, { url: URL_, since }, { url: URL_, since }, { url: URL_, since: { etag: '"v2"' } }]);
  expect(JSON.stringify(await keptFeed("me", URL_))).not.toMatch(/BODY|<rss/);
});

it("asks once more for the whole feed when its copy is gone by then", async () => {
  answers = [{ text: xml("One"), ...since }];
  await read();
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    await forgetAccount();
    return new Response(JSON.stringify(sent.length === 2 ? { notModified: true } : { text: xml("One", "Two") }));
  });
  expect((await read()).titles).toEqual(["One", "Two"]);
  expect(sent.slice(1)).toEqual([{ url: URL_, since }, { url: URL_ }]);
  sent = [];
  answers = [];
  vi.stubGlobal("fetch", async () => (sent.push(1), new Response(JSON.stringify({ notModified: true }))));
  await expect(read()).rejects.toThrow("couldn't be read");
  expect(sent).toHaveLength(2);
});

it("keeps a feed for one account, until it signs out", async () => {
  answers = Array(4).fill({ text: xml("One"), ...since });
  await read();
  me.id = "other";
  await read();
  me.id = null;
  await read();
  me.id = "me";
  await forgetAccount();
  await read();
  expect(sent).toEqual(Array(4).fill({ url: URL_ }));
});

it("keeps nothing it couldn't ask about again, too many feeds, or old ones", async () => {
  answers = [{ text: xml("One") }];
  await read();
  expect(await keptFeed("me", URL_)).toBeNull();
  const feed: ParsedFeed = { scope: "", title: "x", items: [], duplicates: 0, skipped: 0, warnings: [] };
  const now = Date.now();
  await keepFeed("me", "old", { feed, since }, now - MAX_KEPT_AGE - 1000);
  expect(await keptFeed("me", "old")).toBeNull();
  for (let i = 0; i <= MAX_KEPT_FEEDS; i++) await keepFeed("me", `f${i}`, { feed, since }, now - 1000 + i);
  // The old one is gone from the store too, and the least recent of the rest.
  expect(await keptFeed("me", "old", now - MAX_KEPT_AGE)).toBeNull();
  expect(await Promise.all(["f0", "f1", `f${MAX_KEPT_FEEDS}`].map(async (f) => !!(await keptFeed("me", f))))).toEqual([false, true, true]);
});

it("never sends an address that looks private, not even to our own server", async () => {
  for (const [url, why] of [["https://a.example/feed?token=abc", /looks private/], ["https://me:pw@a.example/feed", /starting with https/], ["nonsense", /starting with https/]] as const) await expect(read(url)).rejects.toThrow(why);
  expect(sent).toEqual([]);
});
