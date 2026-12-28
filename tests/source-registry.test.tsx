// @vitest-environment jsdom
// Declaring a source is enough for it to show up everywhere. Only the registry's data is replaced, with
// an extra source that connects by username ("Jukebox") and a parent and child unit (bands and their
// songs); the pages run against the real server code and an in-memory database.
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMe } from "@/client/library";
import { clientSources as builtInClients, type ClientSource } from "@/client/sources";
import { PROVIDER_IDS } from "@/domain/registry";
import { units } from "@/domain/registry-data";
import { defaultConfig } from "@/domain/types";
import { db } from "@/server/db";
import { promoteMedia, type MediaUpsert } from "@/server/library";
import { dispatch } from "@/server/routes";
import { serverSources as builtInServers, type ServerSource } from "@/server/sources";
import { Account } from "@/ui/Account";
import { Library } from "@/ui/Library";
import { Shelves } from "@/ui/Shelves";
import { ShelfEditor } from "@/ui/ShelfEditor";
import { call, freshDb, ORIGIN, seedAccount, sessionFor, testEnv } from "./support";
import { installDomPolyfills } from "./ui-support";

// jsdom brings its own Uint8Array, which PGlite doesn't recognize in the Buffers Node makes.
vi.hoisted(() => {
  globalThis.Uint8Array = Object.getPrototypeOf(Buffer) as Uint8ArrayConstructor;
});
vi.mock("@/domain/registry-data", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/domain/registry-data")>();
  const unit = (singular: string, label: string) => ({
    storage: "media",
    copy: { singular, plural: `${singular}s`, finished: "heard", question: `Which ${singular} do you like more?`, type: "Sound", label, pile: label },
    collection: { id: "sound", label: "Sound" },
    ruleFields: ["genre", "releaseYear"],
    watchStatuses: [],
  });
  return {
    units: { ...actual.units, band: unit("band", "Bands"), song: { ...unit("song", "Songs"), parent: "band" } },
    sources: { ...actual.sources, jukebox: { label: "Jukebox", describe: "Jukebox · Sound", units: ["band", "song"], auth: "username", attribution: "Sound data from Jukebox." } },
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => window.location.pathname,
}));

installDomPolyfills();

const WEBP = Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64");
const ART = "https://art.jukebox.example/";
const serverSources = builtInServers as Record<string, ServerSource>;
const clientSources = builtInClients as Record<string, ClientSource>;
const idle = { run: null, done: true, lastSyncedAt: null };
const step = vi.fn(async () => idle);
const run = vi.fn(async () => {});
serverSources.jukebox = {
  connection: async () => ({ available: true, state: "connected", connected: true, username: "dj", lastSyncedAt: null }),
  sync: { status: async () => idle, step },
  artwork: {
    allowed: (url) => url.startsWith(ART),
    async urls(owner, ids) {
      const { rows } = await db().query<{ id: string; url: string | null }>("SELECT id, data->>'artwork' AS url FROM media_items WHERE account_id = $1 AND id = ANY($2::bigint[])", [owner, ids]);
      return new Map(rows.flatMap((r) => (r.url ? [[Number(r.id), r.url] as const] : [])));
    },
  },
};
clientSources.jukebox = { sync: { subscribe: () => () => {}, getState: () => ({ status: null, running: false, error: null }), run, auto: () => {} } };

const KNOBS = { id: 5, name: "The Knobs" };
let owner: string;
let session: string;
let ids: Map<string, number>;
let fetched: string[];

beforeAll(async () => {
  testEnv({ trakt: true });
  const database = await freshDb();
  owner = await seedAccount(database);
  session = await sessionFor(database, owner);
  const promote = async (unit: string, rows: MediaUpsert[]) => (await db().transaction((tx) => promoteMedia(tx, owner, "jukebox" as never, unit as never, rows))).ids;
  const bands = await promote("band", [
    { externalKey: "5", data: { title: "The Knobs", artwork: `${ART}knobs.webp`, show: KNOBS } },
    { externalKey: "6", data: { title: "Bare", show: { id: 6, name: "Bare" } } },
  ]);
  const songs = await promote("song", [
    { externalKey: "5-1", data: { title: "Dial", show: KNOBS } },
    { externalKey: "5-2", data: { title: "Fader", artwork: `${ART}fader.webp`, show: KNOBS } },
    { externalKey: "6-1", data: { title: "Quiet", show: { id: 6, name: "Bare" } } },
  ]);
  ids = new Map([...bands, ...songs]);
});

beforeEach(() => {
  fetched = [];
  // The pages' own requests go to the real routes; everything else is the outside world.
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    if (input.startsWith("https://")) {
      fetched.push(input);
      return new Response(WEBP, { status: 200 });
    }
    const url = new URL(input, ORIGIN);
    return dispatch(new Request(url, { method: init?.method, body: init?.body, headers: { "content-type": "application/json", origin: ORIGIN, cookie: `bs_session=${session}` } }), url.pathname.split("/").slice(2));
  });
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

const api = (method: string, path: string, body?: unknown) => call(method, path, { session, body });
const names = (el: HTMLElement) => within(el).getAllByRole("button").map((b) => b.textContent!.trim());
const makePile = (unit: string) => api("POST", "/api/shelves", { name: `My ${unit}s`, question: "Which is better?", config: { ...defaultConfig(), unit } });

describe("on the server", () => {
  it("reports the connection and serves both units and the sync", async () => {
    const me = await api("GET", "/api/me");
    expect(Object.keys(me.body.connections)).toEqual(["hardcover", "trakt", "jukebox"]);
    expect(me.body.connections.jukebox).toEqual({ available: true, state: "connected", connected: true, username: "dj", lastSyncedAt: null });
    const songs = await api("GET", "/api/library?unit=song");
    expect(songs.body.items.map((i: { title: string; unit: string; source: string }) => [i.title, i.unit, i.source])).toEqual([["Dial", "song", "jukebox"], ["Fader", "song", "jukebox"], ["Quiet", "song", "jukebox"]]);
    expect((await api("GET", "/api/library?unit=band")).body.items).toHaveLength(2);
    expect((await api("GET", "/api/library?unit=polka")).status).toBe(422);
    expect((await api("POST", "/api/sync/jukebox", { action: "start" })).body).toEqual(idle);
    expect(step).toHaveBeenCalledWith(expect.objectContaining({ id: owner }), "start");
    expect((await api("GET", "/api/sync/import")).status).toBe(404);
  });

  it("makes and lists a pile", async () => {
    const made = await makePile("song");
    expect(made.status).toBe(201);
    const { shelves } = (await api("GET", "/api/shelves")).body;
    expect(shelves).toEqual([expect.objectContaining({ id: made.body.id, unit: "song", size: 3 })]);
    const pile = (await api("GET", `/api/shelves/${made.body.id}`)).body;
    expect(pile.entities.map((e: { name: string }) => e.name).sort()).toEqual(["Dial", "Fader", "Quiet"]);
    // Only the unit's own rule fields.
    const rule = { kind: "group", mode: "all", children: [{ field: "watchStatus", op: "any", values: ["watched"] }] };
    expect((await api("POST", "/api/shelves", { name: "No", question: "Which?", config: { ...defaultConfig(), unit: "song", rule } })).status).toBe(422);
  });

  it("gives a child its parent's artwork, and nothing when neither has any", async () => {
    const art = (key: string) => dispatch(new Request(`${ORIGIN}/api/artwork/${ids.get(key)}`, { headers: { cookie: `bs_session=${session}` } }), ["artwork", String(ids.get(key))]);
    const own = await art("5-2");
    const inherited = await art("5-1");
    expect([own.status, inherited.status]).toEqual([200, 200]);
    expect(Buffer.from(await inherited.arrayBuffer())).toEqual(WEBP);
    expect(fetched).toEqual([`${ART}fader.webp`, `${ART}knobs.webp`]);
    expect((await art("6-1")).status).toBe(404);

    // Units that name each other as parents: the search ends.
    const band = (units as unknown as Record<string, { parent?: string }>).band;
    band.parent = "song";
    await db().query("UPDATE media_items SET external_key = '6' WHERE id = $1", [ids.get("6-1")]);
    try {
      expect((await art("6-1")).status).toBe(404);
      expect((await art("5-1")).status).toBe(200);
    } finally {
      delete band.parent;
      await db().query("UPDATE media_items SET external_key = '6-1' WHERE id = $1", [ids.get("6-1")]);
    }
  });

  it("publishes a child with its parent's artwork behind an opaque id", async () => {
    const { id } = (await makePile("song")).body;
    await api("POST", `/api/shelves/${id}/actions`, { actionId: crypto.randomUUID(), revision: 0, action: { t: "tier", keys: [`m:${ids.get("5-1")}`], tier: "S" } });
    const preview = await api("POST", `/api/shelves/${id}/share/preview`, { title: "Songs", showQuestion: false, scope: { kind: "tiers" } });
    expect(preview.body.payload.entries).toEqual([{ rank: null, tier: "S", title: "Dial", year: null, poster: { imageId: expect.any(String) } }]);
    expect(JSON.stringify(preview.body)).not.toContain(ART);
  });

  it("is never a way to sign in", async () => {
    expect(PROVIDER_IDS).toEqual(["hardcover", "trakt"]);
    expect((await api("POST", "/api/account/link/jukebox", {})).status).toBe(404);
    // Hardcover stays the only method, connected Jukebox or not.
    const last = await api("DELETE", "/api/account/link/hardcover", { confirmed: true });
    expect([last.status, last.body.error]).toEqual([409, "last_method"]);
  });
});

describe("on the pages", () => {
  beforeEach(async () => {
    await act(async () => void (await loadMe(true)));
  });

  it("has a Connections row that syncs, and no sign-in method", async () => {
    render(<Account />);
    const row = document.getElementById("connection-jukebox")!;
    expect(document.getElementById("connections")!.contains(row)).toBe(true);
    expect(within(row).getByRole("heading", { level: 3 }).textContent).toBe("Jukebox · Sound");
    expect(within(row).getByText("Connected as dj")).toBeTruthy();
    expect(names(row)).toEqual(["Sync now"]);
    expect(within(row).queryAllByRole("link")).toHaveLength(0);
    fireEvent.click(within(row).getByRole("button", { name: "Sync now" }));
    expect(run).toHaveBeenCalledWith(true);
    expect(screen.getByText("Sound data from Jukebox.")).toBeTruthy();
    const methods = screen.getByRole("heading", { name: "Sign-in methods" }).closest("section")!;
    expect(methods.textContent).toContain("Hardcover");
    expect(methods.textContent).not.toContain("Jukebox");
    expect(document.getElementById("connection-import")).toBeNull();
  });

  it("has a Library tab with both units", async () => {
    render(<Library />);
    const tabs = screen.getByRole("group", { name: "Collection" });
    expect(names(tabs)).toEqual(["Books", "Sound"]);
    fireEvent.click(within(tabs).getByRole("button", { name: "Sound" }));
    expect(await screen.findByText("2 bands")).toBeTruthy();
    const kinds = screen.getByRole("group", { name: "Sound unit" });
    expect(names(kinds)).toEqual(["Bands", "Songs"]);
    fireEvent.click(within(kinds).getByRole("button", { name: "Songs" }));
    expect(await screen.findByText("3 songs")).toBeTruthy();
  });

  it("has a home tile and a New pile type", async () => {
    render(<Shelves />);
    const tile = screen.getByRole("link", { name: /^Sound bands/ });
    expect(tile.getAttribute("href")).toBe("/new?type=band");
    expect(tile.textContent).toContain("Bands or songs from Jukebox.");
    cleanup();

    render(<ShelfEditor mode="create" />);
    const types = screen.getByRole("group", { name: "Pile type" });
    expect(names(types)).toEqual(["Books", "Movies", "TV", "Import file", "Sound"]);
    fireEvent.click(within(types).getByRole("button", { name: "Sound" }));
    const compare = await screen.findByRole("group", { name: "Compare" });
    expect(names(compare)).toEqual(["Bands", "Songs"]);
    expect(window.location.search).toBe("?type=band");
    fireEvent.click(within(compare).getByRole("button", { name: "Songs" }));
    await waitFor(() => expect(document.querySelector(".ed-stats")!.textContent).toMatch(/^3songs/));
  });
});
