// @vitest-environment jsdom
// Last.fm on the pages when it is switched on: connecting by username, what the library, rules, presets and
// piles say about music, the credit its terms ask for, and what the app is still not told.
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Copyright from "@/app/copyright/page";
import Privacy from "@/app/privacy/page";
import { forgetMe, loadMe } from "@/client/library";
import { templatesFor } from "@/domain/templates";
import type { AnyPublicShelf, Clause } from "@/domain/types";
import { installBridge, uninstallBridge } from "@/native/bridge";
import { db } from "@/server/db";
import { connectLastfm, startLastfmSync, syncStep } from "@/server/lastfm";
import { dispatch } from "@/server/routes";
import { Account } from "@/ui/Account";
import { Library } from "@/ui/Library";
import { suggestPileName } from "@/ui/pileName";
import { PublicShelf } from "@/ui/PublicShelf";
import { clauseLabel, fieldOptions } from "@/ui/Rules";
import { Shelves } from "@/ui/Shelves";
import { ShelfEditor } from "@/ui/ShelfEditor";
import { FakeLastfm, lastfmResponse, type Play } from "./lastfm-support";
import { call, freshDb, ORIGIN, seedAccount, sessionFor, testEnv } from "./support";
import { installDomPolyfills } from "./ui-support";

vi.hoisted(() => {
  // jsdom brings its own Uint8Array, which PGlite doesn't recognize in the Buffers Node makes.
  globalThis.Uint8Array = Object.getPrototypeOf(Buffer) as Uint8ArrayConstructor;
  // The registry reads this when it is imported, as a build does.
  Object.assign(process.env, { SWIPESORT_SOURCES: "lastfm", LASTFM_API_KEY: "f".repeat(32) });
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => window.location.pathname,
}));

// Every row of a cover wall, which jsdom gives no size to lay out in.
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 100,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 100, size: 100, end: (index + 1) * 100 })),
    measure: () => {},
    scrollToIndex: () => {},
  }),
}));

installDomPolyfills();
Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 400 });

const NOW = Math.floor(Date.now() / 1000);
const year = new Date().getFullYear();
const times = (n: number, p: Omit<Play, "at">, at = NOW - 3600): Play[] => Array.from({ length: n }, (_, i) => ({ ...p, at: at - i * 300 }));
const HISTORY = [
  ...times(12, { artist: "Radiohead", album: "OK Computer", track: "Airbag" }),
  ...times(3, { artist: "Radiohead", album: "OK Computer", track: "Lucky" }, NOW - 90_000),
  ...times(2, { artist: "Björk", album: "Homogenic", track: "Jóga" }, Date.UTC(year - 2, 5, 1) / 1000),
];

let session: string;
let owner: string;
let lastfm: FakeLastfm;

beforeEach(async () => {
  testEnv({ trakt: true });
  const database = await freshDb();
  owner = await seedAccount(database);
  session = await sessionFor(database, owner);
  lastfm = new FakeLastfm({ listener: HISTORY });
  forgetMe();
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input, ORIGIN);
    if (url.hostname === "ws.audioscrobbler.com") return lastfmResponse(lastfm, url);
    if (url.origin !== ORIGIN) throw new Error(`unexpected request to ${url.origin}`);
    return dispatch(new Request(url, { method: init?.method, body: init?.body, headers: { "content-type": "application/json", origin: ORIGIN, cookie: `bs_session=${session}` } }), url.pathname.split("/").slice(2));
  });
});
afterEach(() => {
  cleanup();
  uninstallBridge();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

/** The library in place, without the pages having done it. */
async function synced() {
  await connectLastfm(owner, "listener");
  await startLastfmSync(owner);
  while (!(await syncStep(owner, lastfm)).done);
  await act(async () => void (await loadMe(true)));
}
const names = (el: HTMLElement) => within(el).getAllByRole("button").map((b) => b.textContent!.trim());
const href = (el: HTMLElement, name: string | RegExp) => within(el).getByRole("link", { name }).getAttribute("href");
const row = () => document.getElementById("connection-lastfm")!;

describe("Account", () => {
  it("connects a username, imports, credits Last.fm and disconnects", async () => {
    await act(async () => void (await loadMe(true)));
    render(<Account />);
    expect(within(row()).getByRole("heading", { level: 3 }).textContent).toBe("Last.fm · Music");
    expect(row().textContent).toContain("Not connected");
    const input = within(row()).getByLabelText("Last.fm username");
    fireEvent.change(input, { target: { value: "not a name" } });
    fireEvent.click(within(row()).getByRole("button", { name: "Connect Last.fm" }));
    expect(within(row()).getByRole("alert").textContent).toBe("Enter your Last.fm username: 2 to 15 letters, digits, - or _.");
    expect((await db().query("SELECT 1 FROM music_connections")).rows).toEqual([]);

    fireEvent.change(input, { target: { value: " listener " } });
    fireEvent.click(within(row()).getByRole("button", { name: "Connect Last.fm" }));
    await waitFor(() => expect(row().textContent).toContain("Connected as listener"));
    expect(within(row()).queryByRole("textbox")).toBeNull();
    await waitFor(() => expect(row().textContent).toMatch(/Last synced just now/), { timeout: 15_000 });
    expect(names(row())).toEqual(["Sync now", "Disconnect"]);
    const section = document.getElementById("connections")!;
    expect(href(section, "Powered by AudioScrobbler and Last.fm")).toBe("https://www.last.fm");
    expect(href(section, "listener on Last.fm")).toBe("https://www.last.fm/user/listener");
    // Never a way to sign in.
    expect(screen.getByRole("heading", { name: "Sign-in methods" }).closest("section")!.textContent).not.toContain("Last.fm");

    fireEvent.click(within(row()).getByRole("button", { name: "Disconnect" }));
    const dialog = screen.getByRole("dialog", { name: "Disconnect Last.fm" });
    expect(dialog.textContent).toContain("Your piles, rankings and the library already imported stay here.");
    expect(dialog.textContent).not.toMatch(/sign in/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Disconnect Last.fm" }));
    await waitFor(() => expect(row().textContent).toContain("Disconnected. Your piles and imported library stay here."));
    expect(names(row())).toEqual(["Reconnect Last.fm"]);
    expect((await db().query("SELECT 1 FROM media_items WHERE removed_at IS NULL AND source = 'lastfm'")).rows).toHaveLength(7);
  });
});

describe("when this month's requests are used up", () => {
  it("says so and when they reset, and goes on afterwards", async () => {
    const now = new Date();
    await db().query("INSERT INTO lastfm_usage(period, start, requests) VALUES ('month', $1, 50000)", [Date.UTC(now.getUTCFullYear(), now.getUTCMonth()) / 1000]);
    await connectLastfm(owner, "listener");
    await act(async () => void (await loadMe(true)));
    render(<Account />);
    fireEvent.click(within(row()).getByRole("button", { name: "Sync now" }));
    const reset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1)).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
    await waitFor(() => expect(row().textContent).toContain(`Sync stopped: SwipeSort has made all the requests Last.fm allows it this month. They reset on ${reset} (UTC)`));
    expect(lastfm.calls).toEqual([]);

    await db().query("DELETE FROM lastfm_usage");
    await db().query("UPDATE music_runs SET retry_at = NULL");
    fireEvent.click(within(row()).getByRole("button", { name: "Sync now" }));
    await waitFor(() => expect(row().textContent).toMatch(/Last synced just now/), { timeout: 15_000 });
    expect(row().textContent).not.toContain("Sync stopped");
  });
});

describe("Library", () => {
  it("shows music in its own words, typeset, with links to its pages", async () => {
    await synced();
    render(<Library />);
    fireEvent.click(within(screen.getByRole("group", { name: "Collection" })).getByRole("button", { name: "Music" }));
    expect(await screen.findByText("2 artists")).toBeTruthy();
    const kinds = screen.getByRole("group", { name: "Music unit" });
    expect(names(kinds)).toEqual(["Artists", "Albums", "Tracks"]);
    expect(screen.getByText("Played 15×")).toBeTruthy();
    fireEvent.click(within(kinds).getByRole("button", { name: "Tracks" }));
    expect(await screen.findByText("3 tracks")).toBeTruthy();
    expect([...screen.getByRole("combobox", { name: "Sort by" }).querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Sort: Title", "Sort: Year", "Sort: Last played", "Sort: Times played"]);
    expect(href(document.body, "Powered by AudioScrobbler and Last.fm")).toBe("https://www.last.fm");
    expect(href(document.body, "listener on Last.fm")).toBe("https://www.last.fm/user/listener");
    expect(document.querySelector("img")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Jóga, Björk" }));
    const detail = await screen.findByRole("dialog", { name: "Jóga" });
    const facts = Object.fromEntries([...detail.querySelectorAll("dl > div")].map((d) => [d.querySelector("dt")!.textContent, d.querySelector("dd")!.textContent]));
    expect(Object.keys(facts)).toEqual(["Artist", "Released", "Times played", "First played", "Last played"]);
    expect(facts).toMatchObject({ Artist: "Björk", "Times played": "2" });
    expect(detail.textContent).toContain("Björk · Homogenic");
    expect(href(detail, "Last.fm")).toBe("https://www.last.fm/music/Bj%C3%B6rk/_/J%C3%B3ga");
    expect(document.body.textContent).not.toMatch(/watched|\bshow\b/i);
  });
});

describe("New pile", () => {
  it("offers music, its presets and its own conditions", async () => {
    await synced();
    render(<Shelves />);
    expect(screen.getByRole("link", { name: /^Music artists/ }).textContent).toContain("Artists, albums or tracks from Last.fm.");
    cleanup();
    window.history.replaceState(null, "", "/new?type=album");
    render(<ShelfEditor mode="create" />);
    expect(names(screen.getByRole("group", { name: "Pile type" }))).toEqual(["Books", "Movies", "TV", "Music", "Import file"]);
    await waitFor(() => expect(document.querySelector(".ed-stats")!.textContent).toMatch(/^2albums/));
    fireEvent.click(screen.getByRole("button", { name: /Albums I've played 10\+ times/ }));
    await waitFor(() => expect(document.querySelector(".ed-stats")!.textContent).toMatch(/^1album/));
    expect(href(document.querySelector<HTMLElement>(".ed-side")!, "Powered by AudioScrobbler and Last.fm")).toBe("https://www.last.fm");
  });

  it("asks to connect first, on Account", async () => {
    await act(async () => void (await loadMe(true)));
    window.history.replaceState(null, "", "/new?type=track");
    render(<ShelfEditor mode="create" />);
    expect((await screen.findByRole("link", { name: "Connect Last.fm" })).getAttribute("href")).toBe("/account#connection-lastfm");
  });

  it("has three presets, and plays only decide what is in a pile", async () => {
    await synced();
    const presets = (["album", "track", "artist"] as const).map((u) => templatesFor(u)[1]);
    expect(presets.map((t) => t.name)).toEqual(["Albums I've played 10+ times", "Tracks by one artist", "Top artists this year"]);
    const make = async (unit: string, children: Clause[]) => {
      const template = templatesFor(unit as "album")[1];
      const { body, status } = await call("POST", "/api/shelves", { session, body: { name: "P", question: template.question, config: { ...template.config, rule: { kind: "group", mode: "all", children } } } });
      expect(status).toBe(201);
      const pile = (await call("GET", `/api/shelves/${body.id}`, { session })).body;
      return { names: pile.entities.map((e: { name: string }) => e.name).sort(), ranked: pile.projection.order, unplaced: pile.projection.unplaced.length };
    };
    const rule = (i: number) => presets[i].config.rule.children as Clause[];
    expect(await make("album", rule(0))).toEqual({ names: ["OK Computer"], ranked: [], unplaced: 1 });
    const radiohead = (await call("GET", "/api/library?unit=artist", { session })).body.items.find((i: { title: string }) => i.title === "Radiohead").show.id;
    expect((await make("track", [{ field: "showId", op: "in", values: [radiohead] }])).names).toEqual(["Airbag", "Lucky"]);
    expect((await make("artist", rule(2))).names).toEqual(NOW - 3600 >= Date.UTC(year, 0, 1) / 1000 ? ["Radiohead"] : []);
    // What music doesn't have can't be asked for.
    const bad = await call("POST", "/api/shelves", { session, body: { name: "P", question: "Which?", config: { ...presets[0].config, rule: { kind: "group", mode: "all", children: [{ field: "watchStatus", op: "any", values: ["watched"] }] } } } });
    expect(bad.body.message).toBe("That condition isn't available for albums.");
  });

  it("words conditions and names for the unit", () => {
    const labels = (u: "artist" | "track" | "movie" | "episode") => fieldOptions(u).map((f) => f.label);
    expect(labels("artist")).toEqual(["Times played", "First played", "Last played"]);
    expect(labels("track")).toEqual(["Release year", "Artist", "Times played", "First played", "Last played"]);
    expect(labels("movie")).toEqual(["Genre", "Release year", "Your rating", "Watch status", "Times watched", "First watched", "Last watched"]);
    expect(labels("episode")).toContain("Show");
    const lookup = { series: new Map(), lists: new Map(), shows: new Map([[7, "Radiohead"]]) };
    const by: Clause = { field: "showId", op: "in", values: [7] };
    expect(clauseLabel(by, lookup, "track")).toBe("Artist is Radiohead");
    expect(clauseLabel({ field: "playCount", op: "range", min: 10, max: null }, lookup, "album")).toBe("Times played from 10");
    expect(suggestPileName("track", { kind: "group", mode: "all", children: [by] }, { series: "individual", seriesOverrides: {}, seriesChoice: {}, custom: [] }, lookup)).toBe("Radiohead Tracks");
  });
});

describe("sharing", () => {
  it("publishes titles and artists only, linked and credited", async () => {
    await synced();
    const { id } = (await call("POST", "/api/shelves", { session, body: { name: "Songs", question: "Which?", config: templatesFor("track")[0].config } })).body;
    const items = (await call("GET", "/api/library?unit=track", { session })).body.items as { id: number; title: string }[];
    await call("POST", `/api/shelves/${id}/actions`, { session, body: { actionId: crypto.randomUUID(), revision: 0, action: { t: "tier", keys: [`m:${items.find((i) => i.title === "Airbag")!.id}`], tier: "S" } } });
    const { payload } = (await call("POST", `/api/shelves/${id}/share/preview`, { session, body: { title: "Songs", showQuestion: false, scope: { kind: "tiers" } } })).body as { payload: AnyPublicShelf };
    expect(payload.entries).toEqual([{ rank: null, tier: "S", title: "Airbag", show: "Radiohead" }]);
    render(<PublicShelf shelf={payload} takedownEmail={null} />);
    expect(href(document.body, "Airbag — Radiohead")).toBe("https://www.last.fm/music/Radiohead/_/Airbag");
    expect(href(document.body, "Powered by AudioScrobbler and Last.fm")).toBe("https://www.last.fm");
    expect(document.body.textContent).not.toContain("listener");
  });
});

describe("Privacy and Copyright", () => {
  it("say what is read and kept, with the credit", () => {
    render(<Privacy />);
    expect(screen.getByRole("heading", { name: "What we read from Last.fm" })).toBeTruthy();
    expect(document.body.textContent).toContain("Without another sync they are deleted after a week.");
    expect(href(document.body, "Powered by AudioScrobbler and Last.fm")).toBe("https://www.last.fm");
    cleanup();
    render(<Copyright />);
    expect(href(document.body, "Powered by AudioScrobbler and Last.fm")).toBe("https://www.last.fm");
  });
});

describe("the native app", () => {
  it("is told of no unit, collection or sync it can't show", async () => {
    await synced();
    await call("POST", "/api/shelves", { session, body: { name: "Songs", question: "Which?", config: templatesFor("track")[0].config } });
    await db().query("UPDATE music_connections SET last_synced_at = NULL");
    const pushed: unknown[] = [];
    vi.stubGlobal("webkit", { messageHandlers: { swipesort: { postMessage: (m: unknown) => pushed.push(m) } } });
    installBridge();
    const bridge = window.swipesortBridge!;
    expect(await bridge.call("shelves")).toEqual([]);
    expect(await bridge.call("libraryPage", { unit: "book" })).toMatchObject({ collections: ["books"] });
    expect(Object.keys(((await bridge.call("me")) as { connections: object }).connections)).toEqual(["hardcover", "trakt"]);
    await expect(bridge.call("sync", { provider: "lastfm", start: true })).rejects.toThrow("provider must be hardcover or trakt.");
    // It went on syncing meanwhile, as the website does, without a word.
    await waitFor(async () => expect((await db().query("SELECT 1 FROM music_connections WHERE last_synced_at IS NOT NULL")).rows).toHaveLength(1), { timeout: 15_000 });
    expect(pushed.length).toBeGreaterThan(0);
    expect(JSON.stringify(pushed)).not.toMatch(/last\.?fm|"track"|music/i);
    // One that says it knows them gets them.
    expect(await bridge.call("shelves", { units: ["book", "artist", "album", "track"] })).toMatchObject([{ unit: "track", name: "Songs" }]);
    expect(await bridge.call("libraryPage", { unit: "track", limit: 1 })).toMatchObject({ collections: ["books", "music"], total: 3 });
  });
});
