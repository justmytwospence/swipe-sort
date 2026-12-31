// @vitest-environment jsdom
// Last.fm needs an API key. Without one nobody can tell it is there: not from any page, list or route, not
// even with rows left from a time it was on, and nothing calls it.
import "fake-indexeddb/auto";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { createElement, type ReactElement } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMe } from "@/client/library";
import { collectionOptions } from "@/client/libraryQuery";
import { autoSyncAll, syncedSources } from "@/client/sources";
import { openSources } from "@/domain/gates";
import { MEDIA_UNITS } from "@/domain/media";
import { CONNECTION_IDS, PROVIDER_IDS, SOURCE_IDS, UNITS } from "@/domain/registry";
import { defaultConfig } from "@/domain/types";
import Copyright from "@/app/copyright/page";
import Privacy from "@/app/privacy/page";
import { availability, getConfig } from "@/server/config";
import { sha256 } from "@/server/crypto";
import { db } from "@/server/db";
import { connectLastfm, httpTransport } from "@/server/lastfm";
import { publicSnapshot } from "@/server/shares";
import { Account } from "@/ui/Account";
import { Landing } from "@/ui/Landing";
import { Library } from "@/ui/Library";
import { ShelfEditor } from "@/ui/ShelfEditor";
import { Shell } from "@/ui/Shell";
import { Shelves } from "@/ui/Shelves";
import { call, freshDb, ORIGIN, seedAccount, sessionFor, testEnv } from "./support";
import { installDomPolyfills } from "./ui-support";

// jsdom brings its own Uint8Array, which PGlite doesn't recognize in the Buffers Node makes.
vi.hoisted(() => {
  globalThis.Uint8Array = Object.getPrototypeOf(Buffer) as Uint8ArrayConstructor;
  for (const k of ["SWIPESORT_SOURCES", "LASTFM_API_KEY"]) delete process.env[k];
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => window.location.pathname,
}));

installDomPolyfills();

const MUSIC = ["artist", "album", "track"];
const WORDS = /last\.?fm|audioscrobbler|scrobbl|\bmusic\b|\balbums?\b|\bartists?\b|\btracks?\b/i;
const PILE = "00000000-0000-4000-8000-00000000a1b0";
const TOKEN = "t".repeat(43);

let session: string;
let owner: string;
let network: ReturnType<typeof vi.fn>;

beforeAll(async () => {
  testEnv({ trakt: true });
  const database = await freshDb();
  owner = await seedAccount(database);
  session = await sessionFor(database, owner);
  // What would be there if it had been on once: a connection, an album, a pile of albums and a shared page.
  await db().query("INSERT INTO music_connections(account_id, username) VALUES ($1, 'listener')", [owner]);
  await db().query("INSERT INTO media_items(account_id, source, unit, external_key, data) VALUES ($1, 'lastfm', 'album', 'k', $2)", [owner, JSON.stringify({ title: "Pablo Honey", plays: 12 })]);
  await db().query("INSERT INTO shelves(id, account_id, name, question, config) VALUES ($1, $2, 'Records', 'Which?', $3)", [PILE, owner, JSON.stringify({ ...defaultConfig(), unit: "album" })]);
  const payload = { title: "Records", question: null, scope: { kind: "ranking" }, unit: "album", entries: [], publishedAt: new Date().toISOString() };
  await db().query("INSERT INTO shares(account_id, shelf_id, digest, options, payload, published_at) VALUES ($1, $2, $3, '{}', $4, now())", [owner, PILE, sha256(TOKEN), JSON.stringify(payload)]);
});

beforeEach(() => {
  network = vi.fn(async () => Promise.reject(new Error("no network in tests")));
  vi.stubGlobal("fetch", network);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const api = (method: string, path: string, body?: unknown) => call(method, path, { session, body });

describe("the gate", () => {
  it("opens with a key and nothing else", () => {
    for (const env of [{}, { LASTFM_API_KEY: "" }, { LASTFM_API_KEY: " " }]) expect(openSources(env)).toEqual([]);
    expect(openSources({ LASTFM_API_KEY: "f".repeat(32) })).toEqual(["lastfm"]);
  });

  it("is what a build puts in the pages, whatever is set by hand, and never the key", async () => {
    vi.stubEnv("SWIPESORT_SOURCES", "lastfm");
    expect((await import("../next.config")).default.env).toEqual({ SWIPESORT_SOURCES: "" });
    vi.resetModules();
    vi.stubEnv("LASTFM_API_KEY", "f".repeat(32));
    const config = (await import("../next.config")).default;
    expect(config.env).toEqual({ SWIPESORT_SOURCES: "lastfm" });
    expect(JSON.stringify([config, await config.headers?.()])).not.toContain("f".repeat(32));
  });
});

describe("with the default settings", () => {
  it("is in no list", () => {
    expect(SOURCE_IDS).toEqual(["hardcover", "trakt", "import"]);
    expect(CONNECTION_IDS).toEqual(["hardcover", "trakt"]);
    expect(PROVIDER_IDS).toEqual(["hardcover", "trakt"]);
    expect(UNITS).toEqual(["book", "movie", "show", "season", "episode", "item"]);
    expect(MEDIA_UNITS).toEqual(["movie", "show", "season", "episode", "item"]);
    expect(syncedSources().map((s) => s.id)).toEqual(["hardcover", "trakt"]);
    expect(collectionOptions(null, 1, 1)).toEqual(["books", "imports"]);
    expect(availability()).toEqual({ hardcover: true, trakt: true });
    expect(getConfig().lastfm).toBeNull();
  });

  it("answers on no route, and says nothing about what is stored", async () => {
    expect(Object.keys((await api("GET", "/api/me")).body.connections)).toEqual(["hardcover", "trakt"]);
    expect((await api("GET", "/api/sync/lastfm")).status).toBe(404);
    for (const action of ["start", "continue"]) expect((await api("POST", "/api/sync/lastfm", { action })).status).toBe(404);
    expect((await api("POST", "/api/connections/lastfm", { username: "listener" })).status).toBe(404);
    expect((await api("DELETE", "/api/connections/lastfm")).status).toBe(404);
    expect((await api("POST", "/api/account/link/lastfm", {})).status).toBe(404);
    for (const unit of MUSIC) {
      expect((await api("GET", `/api/library?unit=${unit}`)).status, unit).toBe(422);
      expect((await api("POST", "/api/shelves", { name: "X", question: "Which?", config: { ...defaultConfig(), unit } })).status, unit).toBe(422);
    }
    expect((await api("GET", "/api/shelves")).body.shelves).toEqual([]);
    const pile = await api("GET", `/api/shelves/${PILE}`);
    expect([pile.status, JSON.stringify(pile.body).match(WORDS)]).toEqual([422, null]);
    expect(await publicSnapshot(TOKEN)).toBeNull();
    // Untouched, for when it may be used.
    expect((await db().query("SELECT username FROM music_connections")).rows).toEqual([{ username: "listener" }]);
    expect(network).not.toHaveBeenCalled();
  });

  it("has nothing that could call Last.fm", async () => {
    expect(() => httpTransport()).toThrow("Not found");
    await expect(connectLastfm(owner, "listener")).rejects.toThrow("Not found");
    expect(network).not.toHaveBeenCalled();
  });
});

describe("on the pages", () => {
  const requests: string[] = [];
  beforeEach(async () => {
    requests.length = 0;
    // The pages' own requests go to the real routes; anything else would be the outside world.
    network.mockImplementation(async (input: string, init?: RequestInit) => {
      requests.push(input);
      if (!input.startsWith("/api/")) throw new Error(`unexpected request to ${input}`);
      const { dispatch } = await import("@/server/routes");
      const url = new URL(input, ORIGIN);
      return dispatch(new Request(url, { method: init?.method, body: init?.body, headers: { "content-type": "application/json", origin: ORIGIN, cookie: `bs_session=${session}` } }), url.pathname.split("/").slice(2));
    });
    await act(async () => void (await loadMe(true)));
  });

  it.each<[string, string, () => ReactElement, RegExp]>([
    ["Landing", "/", () => <Landing available={availability()} />, /Start ranking/],
    ["Account", "/account", () => <Account />, /Trakt · Movies and TV/],
    ["Library", "/library", () => <Library />, /Library/],
    ["home", "/", () => createElement(Shell, null, <Shelves />), /Start from a template/],
    ["New pile", "/new", () => <ShelfEditor mode="create" />, /Import file/],
    ["New pile, asked for albums", "/new?type=album", () => <ShelfEditor mode="create" type="album" />, /Import file/],
  ])("shows nothing of it: %s", async (_name, path, page, ready) => {
    window.history.replaceState(null, "", path);
    render(page());
    await waitFor(() => expect(document.body.textContent).toMatch(ready));
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    expect(document.body.innerHTML.replace(/lucide[\w-]*/g, "").match(WORDS)).toBeNull();
    expect(screen.queryByRole("button", { name: "Music" })).toBeNull();
    expect(requests.filter((r) => !r.startsWith("/api/") || WORDS.test(r))).toEqual([]);
  });

  it("isn't mentioned on Privacy and Copyright", () => {
    for (const page of [<Privacy key="p" />, <Copyright key="c" />]) {
      render(page);
      expect(document.body.textContent).toMatch(/Hardcover/);
      expect(document.body.innerHTML).not.toMatch(/last\.?fm|audioscrobbler/i);
      cleanup();
    }
  });

  it("isn't synced even when an account claims to be connected to it", async () => {
    const me = await loadMe(true);
    const connected = { available: true, state: "connected" as const, connected: true, username: "x", lastSyncedAt: null };
    requests.length = 0;
    autoSyncAll({ ...me!, connections: { hardcover: { ...connected, state: "none" }, trakt: { ...connected, state: "none" }, lastfm: connected } });
    expect(requests).toEqual([]);
  });
});
