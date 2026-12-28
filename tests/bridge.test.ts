// @vitest-environment jsdom
// The native bridge page (docs/native-bridge.md): every call against the fake server, and every push
// the app gets through its `window.webkit.messageHandlers.swipesort` handler, in the contract's shapes.
import "fake-indexeddb/auto";
import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, get } from "@/client/api";
import type { Me, SyncStatus } from "@/client/library";
import { runPasskey, PasskeyError } from "@/client/passkeys";
import type { ShelfSummary } from "@/client/shelves";
import NativeBridgePage, { metadata } from "@/app/native/bridge/page";
import { BRIDGE_VERSION, installBridge, toView, uninstallBridge, type ShelfView } from "@/native/bridge";
import { FakeServer, installDomPolyfills, makeSnapshot } from "./ui-support";

vi.mock("@/client/passkeys", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/client/passkeys")>();
  return { ...actual, runPasskey: vi.fn(actual.runPasskey) };
});

installDomPolyfills();

type Message = { type: string } & Record<string, unknown>;
type Sent = { url: string; method: string; body: unknown };

const ACCOUNT = "acct-bridge";
const root = document.documentElement;
let server: FakeServer;
let signedIn: boolean;
let me: Me;
let sent: Sent[];
let messages: Message[];
let replies: (m: Message) => unknown;
let route: (path: string, method: string, body: unknown) => Response | Promise<Response> | null;
let n = 0;
const newId = () => `pile-${++n}`;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** An hour ago: recent enough that the page does not start an import of its own. */
const SYNCED = new Date(Date.now() - 3600_000).toISOString();

function makeMe(over: Partial<Me["account"]> = {}): Me {
  const conn = (state: "connected" | "none", username: string | null) => ({ available: true, state, connected: state === "connected", username, lastSyncedAt: state === "connected" ? SYNCED : null });
  return {
    account: { id: ACCOUNT, username: "reader", displayName: null, grantLost: false, lastSyncedAt: null, libraryRevision: 1, recentAuth: true, ...over },
    connections: { hardcover: conn("connected", "reader"), trakt: conn("none", null) },
    passkeys: [{ id: "pk1", createdAt: "2026-01-01T00:00:00.000Z", lastUsedAt: null }],
    publishing: false,
  };
}

const SUMMARY: ShelfSummary = {
  id: "pile-summary",
  unit: "movie",
  importId: null,
  name: "Films",
  question: "Which movie did you like more?",
  lastActiveAt: "2026-01-03T00:00:00.000Z",
  size: 6,
  placed: 2,
  unplaced: 4,
  judgments: 1,
  top: [{ key: "m:1", kind: "item", name: "Movie 1", authors: ["2001"], bookIds: [1], covers: [{ url: "/api/artwork/1", color: "#123456", width: 300, height: 450 }, null] }],
  preview: false,
  shared: true,
};

const done = (fetched: number): SyncStatus => ({ run: { id: "run", phase: "done", fetched, retry_at: null, error: null }, done: true, lastSyncedAt: "2026-01-04T00:00:00.000Z" });

const call = (name: string, args: Record<string, unknown> = {}) => window.swipesortBridge!.call(name, args);

const libraryBooks = Array.from({ length: 64 }, (_, i) => ({
  id: i + 1, title: `Book ${String(i + 1).padStart(2, "0")}`, authors: ["Test Writer"],
  genre: "Fiction", genres: ["Fiction"], tags: [], labels: [], series: [], status: 3, form: "novel",
  classification: "fiction", image: null, removed: false, formSource: "hardcover", classificationSource: "hardcover",
}));
const pushes = (type: string) => messages.filter((m) => m.type === type);
const shelfPushes = (id: string) => pushes("shelf").filter((m) => m.id === id).map((m) => m.view as ShelfView);

beforeEach(() => {
  server = new FakeServer();
  signedIn = true;
  me = makeMe();
  sent = [];
  messages = [];
  replies = () => null;
  route = () => null;
  localStorage.clear();
  // A pile from an earlier test may still be saving: its late writes must not land on this test's server.
  const firstId = n + 1;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      const earlier = /^\/api\/shelves\/pile-(\d+)\//.exec(url.pathname);
      if (earlier && Number(earlier[1]) < firstId) return json(404, { error: "not_found", message: "Gone" });
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      sent.push({ url: url.pathname, method, body });
      const custom = route(url.pathname, method, body);
      if (custom) return custom;
      if (url.pathname === "/api/me") return signedIn ? json(200, me) : json(401, { error: "unauthorized", message: "Sign in" });
      if (!signedIn && url.pathname.startsWith("/api/")) return json(401, { error: "unauthorized", message: "Sign in" });
      if (url.pathname === "/api/shelves" && method === "GET") return json(200, { shelves: [SUMMARY] });
      if (url.pathname === "/api/logout") return json(200, {});
      if (url.pathname === "/api/account" && method === "PATCH") {
        if ("handedness" in body) {
          me = makeMe({ handedness: body.handedness });
          return json(200, { handedness: body.handedness });
        }
        me = makeMe({ displayName: body.displayName });
        return json(200, { displayName: body.displayName });
      }
      return server.fetch(input, init);
    }),
  );
  Object.assign(window, {
    webkit: {
      messageHandlers: {
        swipesort: {
          postMessage: vi.fn(async (m: Message) => {
            messages.push(JSON.parse(JSON.stringify(m)));
            return replies(m);
          }),
        },
      },
    },
  });
});

afterEach(async () => {
  cleanup();
  uninstallBridge();
  // Leave each test signed out locally, so the next one starts from a fresh account binding.
  signedIn = false;
  const { forgetMe } = await import("@/client/library");
  forgetMe();
  Reflect.deleteProperty(window, "webkit");
  delete root.dataset.platform;
  vi.unstubAllGlobals();
  vi.mocked(runPasskey).mockReset();
});

/** Install the bridge and wait for its first account push. */
async function start() {
  installBridge();
  await vi.waitFor(() => expect(pushes("me").length).toBeGreaterThan(0));
}

describe("the page", () => {
  it("renders nothing, installs the bridge and says it is ready", async () => {
    const { container } = render(createElement(NativeBridgePage));
    expect(container.innerHTML).toBe("");
    await vi.waitFor(() => expect(messages[0]).toEqual({ type: "ready", version: BRIDGE_VERSION }));
    expect(typeof window.swipesortBridge?.call).toBe("function");
    expect(pushes("ready")).toHaveLength(1);
  });

  it("is never indexed", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it("binds the store to the signed-in account and pushes it", async () => {
    await start();
    expect(pushes("me")[0]).toEqual({
      type: "me",
      me: {
        account: { id: ACCOUNT, username: "reader", displayName: null, handedness: "right", recentAuth: true },
        connections: {
          hardcover: { available: true, state: "connected", username: "reader", lastSyncedAt: SYNCED },
          trakt: { available: true, state: "none", username: null, lastSyncedAt: null },
        },
        passkeys: [{ id: "pk1", createdAt: "2026-01-01T00:00:00.000Z", lastUsedAt: null }],
      },
    });
    expect(localStorage.getItem("bs_account")).toBe(ACCOUNT);
  });

  it("rejects an unknown call with a code", async () => {
    await start();
    await expect(call("nope")).rejects.toMatchObject({ code: "unknown_call", name: "unknown_call" });
  });
});

describe("account calls", () => {
  it("me: the account, or null when signed out", async () => {
    await start();
    expect(await call("me")).toMatchObject({ account: { id: ACCOUNT } });
    signedIn = false;
    expect(await call("me")).toBeNull();
    // The session ended elsewhere: the page forgets the account and says so.
    await vi.waitFor(() => expect(pushes("me").at(-1)).toEqual({ type: "me", me: null }));
  });

  it("me: offline with a known account answers from it; with none it throws offline", async () => {
    await start();
    route = (path) => (path === "/api/me" ? (() => { throw new TypeError("Failed to fetch"); })() : null);
    expect(await call("me")).toMatchObject({ account: { id: ACCOUNT } });
    const { forgetMe } = await import("@/client/library");
    forgetMe();
    await expect(call("me")).rejects.toMatchObject({ code: "offline" });
  });

  it("signOut: logs out, forgets the queue and the account, pushes me null", async () => {
    await start();
    expect(await call("signOut")).toBeNull();
    expect(sent.some((s) => s.url === "/api/logout" && s.method === "POST")).toBe(true);
    expect(localStorage.getItem("bs_account")).toBeNull();
    expect(pushes("me").at(-1)).toEqual({ type: "me", me: null });
  });

  it("setDisplayName: saves (trimmed, empty is the automatic name) and pushes the new account", async () => {
    await start();
    expect(await call("setDisplayName", { name: "  Spencer " })).toBeNull();
    expect(sent.find((s) => s.method === "PATCH")?.body).toEqual({ displayName: "Spencer" });
    await vi.waitFor(() => expect((pushes("me").at(-1)?.me as { account: { displayName: string } }).account.displayName).toBe("Spencer"));
    await call("setDisplayName", { name: null });
    expect(sent.filter((s) => s.method === "PATCH").at(-1)?.body).toEqual({ displayName: null });
    await expect(call("setDisplayName", { name: 3 })).rejects.toMatchObject({ code: "bad_request" });
  });

  it("setHandedness: saves left or right and pushes it; anything else is a bad request", async () => {
    await start();
    expect(await call("setHandedness", { handedness: "left" })).toBeNull();
    expect(sent.find((s) => s.method === "PATCH")?.body).toEqual({ handedness: "left" });
    await vi.waitFor(() => expect((pushes("me").at(-1)?.me as { account: { handedness: string } }).account.handedness).toBe("left"));
    await expect(call("setHandedness", { handedness: "up" })).rejects.toMatchObject({ code: "bad_request" });
    await expect(call("setHandedness", {})).rejects.toMatchObject({ code: "bad_request" });
  });

  it("passkey: ok, cancelled or the error code, and the account reloads after a success", async () => {
    await start();
    vi.mocked(runPasskey).mockResolvedValueOnce(undefined);
    const before = sent.filter((s) => s.url === "/api/me").length;
    expect(await call("passkey", { purpose: "add" })).toBe("ok");
    expect(runPasskey).toHaveBeenCalledWith("add");
    expect(sent.filter((s) => s.url === "/api/me").length).toBe(before + 1);
    vi.mocked(runPasskey).mockRejectedValueOnce(new PasskeyError("cancelled", "Passkey cancelled. Try again."));
    expect(await call("passkey", { purpose: "login" })).toBe("cancelled");
    vi.mocked(runPasskey).mockRejectedValueOnce(new PasskeyError("exists", "Already"));
    expect(await call("passkey", { purpose: "create" })).toBe("exists");
    await expect(call("passkey", { purpose: "steal" })).rejects.toMatchObject({ code: "bad_request" });
  });

  it("passkey: without WebAuthn (jsdom) the code is unsupported", async () => {
    await start();
    const { runPasskey: real } = await vi.importActual<typeof import("@/client/passkeys")>("@/client/passkeys");
    vi.mocked(runPasskey).mockImplementationOnce(real);
    expect(await call("passkey", { purpose: "login" })).toBe("unsupported");
  });
});

describe("signIn and link in the app", () => {
  beforeEach(() => {
    root.dataset.platform = "ios";
  });

  it("signIn: opens the auth session, redeems the code, stays on the page and reloads the account", async () => {
    signedIn = false;
    installBridge();
    replies = (m) => (m.type === "authSession" ? { url: "swipesort://auth?code=the-code" } : null);
    route = (path) => {
      if (path !== "/api/auth/handoff") return null;
      signedIn = true;
      return json(200, { returnTo: "/" });
    };
    expect(await call("signIn", { provider: "trakt" })).toBe("signedIn");
    expect(pushes("authSession")).toEqual([{ type: "authSession", url: `${window.location.origin}/api/auth/trakt/start?native=ios`, scheme: "swipesort" }]);
    expect(sent.find((s) => s.url === "/api/auth/handoff")?.body).toEqual({ code: "the-code" });
    expect(window.location.pathname).toBe("/");
    await vi.waitFor(() => expect(pushes("me").at(-1)).toMatchObject({ type: "me", me: { account: { id: ACCOUNT } } }));
  });

  it("signIn: cancelled and failed", async () => {
    signedIn = false;
    installBridge();
    replies = (m) => (m.type === "authSession" ? { cancelled: true } : null);
    expect(await call("signIn", { provider: "hardcover" })).toBe("cancelled");
    replies = (m) => (m.type === "authSession" ? { url: "swipesort://auth?error=denied" } : null);
    expect(await call("signIn", { provider: "hardcover" })).toBe("failed");
    replies = (m) => (m.type === "authSession" ? { url: "swipesort://auth?code=c" } : null);
    route = (path) => (path === "/api/auth/handoff" ? json(200, { returnTo: "/?signin=disconnected" }) : null);
    expect(await call("signIn", { provider: "hardcover" })).toBe("failed");
    await expect(call("signIn", { provider: "goodreads" })).rejects.toMatchObject({ code: "bad_request" });
  });

  it("link: linked, cancelled, failed, and the server's refusal as a code", async () => {
    await start();
    replies = (m) => (m.type === "authSession" ? { url: "swipesort://auth?code=l" } : null);
    route = (path) =>
      path === "/api/account/link/trakt" ? json(200, { url: `${window.location.origin}/api/auth/native/link?ticket=t` }) : path === "/api/auth/handoff" ? json(200, { returnTo: "/account?linked=trakt" }) : null;
    expect(await call("link", { provider: "trakt" })).toBe("linked");
    expect(sent.find((s) => s.url === "/api/account/link/trakt")?.body).toEqual({ native: "ios" });
    replies = () => ({ cancelled: true });
    expect(await call("link", { provider: "trakt" })).toBe("cancelled");
    replies = (m) => (m.type === "authSession" ? { url: "swipesort://auth?code=l" } : null);
    route = (path) => (path === "/api/account/link/trakt" ? json(200, { url: "https://x/t" }) : path === "/api/auth/handoff" ? json(403, { error: "switched", message: "x" }) : null);
    expect(await call("link", { provider: "trakt" })).toBe("failed");
    route = (path) => (path === "/api/account/link/trakt" ? json(403, { error: "reauth", message: "Sign in again first." }) : null);
    await expect(call("link", { provider: "trakt" })).rejects.toMatchObject({ code: "reauth", message: "Sign in again first." });
  });
});

describe("piles", () => {
  it("shelves: the list in the contract's shape, then a push on every reload", async () => {
    await start();
    const expected = {
      id: "pile-summary",
      unit: "movie",
      name: "Films",
      question: "Which movie did you like more?",
      lastActiveAt: "2026-01-03T00:00:00.000Z",
      size: 6,
      placed: 2,
      unplaced: 4,
      judgments: 1,
      top: [{ key: "m:1", kind: "item", name: "Movie 1", authors: ["2001"], covers: [{ url: "/api/artwork/1", color: "#123456", width: 300, height: 450 }, null] }],
      preview: false,
      shared: true,
    };
    expect(await call("shelves")).toEqual([expected]);
    await vi.waitFor(() => expect(pushes("shelves").at(-1)).toEqual({ type: "shelves", shelves: [expected] }));
    const { reloadShelves } = await import("@/client/shelves");
    route = (path, method) => (path === "/api/shelves" && method === "GET" ? json(200, { shelves: [{ ...SUMMARY, name: "Films, renamed" }] }) : null);
    await reloadShelves();
    expect((pushes("shelves").at(-1)?.shelves as { name: string }[])[0].name).toBe("Films, renamed");
  });

  it("shelves: only piles of units the app knows, in the answer and in pushes", async () => {
    await start();
    // "album" stands for a unit newer than the app.
    const pile = (unit: string) => ({ ...SUMMARY, id: unit, unit });
    route = (path, method) => (path === "/api/shelves" && method === "GET" ? json(200, { shelves: ["book", "movie", "show", "season", "episode", "item", "album"].map(pile) }) : null);
    const ids = (list: unknown) => (list as { id: string }[]).map((s) => s.id);
    expect(ids(await call("shelves"))).toEqual(["book", "movie", "show", "season", "episode", "item"]);
    expect(ids(pushes("shelves").at(-1)?.shelves)).toEqual(["book", "movie", "show", "season", "episode", "item"]);
    expect(ids(await call("shelves", { units: ["book", "album", "podcast"] }))).toEqual(["book", "album"]);
    expect(ids(pushes("shelves").at(-1)?.shelves)).toEqual(["book", "album"]);
    await expect(call("shelves", { units: "book" })).rejects.toMatchObject({ code: "bad_request" });
    await expect(call("shelves", { units: [1] })).rejects.toMatchObject({ code: "bad_request" });
  });

  it("shelves: a reload already in flight (from before a change) is not the answer", async () => {
    await start();
    const { reloadShelves } = await import("@/client/shelves");
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let name = "Before";
    route = (path, method) => {
      if (path !== "/api/shelves" || method !== "GET") return null;
      const now = name;
      return held.then(() => json(200, { shelves: [{ ...SUMMARY, name: now }] }));
    };
    const stale = reloadShelves();
    name = "After";
    const answer = call("shelves");
    release();
    await stale;
    expect(((await answer) as { name: string }[])[0].name).toBe("After");
  });

  it("shelves: a failed load is an error with a code", async () => {
    await start();
    route = (path) => (path === "/api/shelves" ? json(500, { error: "boom" }) : null);
    await expect(call("shelves")).rejects.toMatchObject({ code: "load_failed" });
  });

  it("openShelf: the loaded pile as a ShelfView", async () => {
    await start();
    const id = newId();
    const view = (await call("openShelf", { id })) as ShelfView;
    expect(view).toMatchObject({
      id,
      name: "Test",
      unit: "book",
      copy: { singular: "book", plural: "books" },
      status: "saved",
      loadError: null,
      staleCount: 0,
      thinking: false,
      canUndo: false,
      tiers: {},
      tierOrder: [],
      excluded: [],
      roundLength: 10,
      round: { goal: "continue", prompt: { a: "b:1", b: "b:2" }, count: 0, choices: 0, skips: 0, recap: null, quick: [], quickIndex: 0 },
    });
    expect(view.entities.map((e) => e.key)).toEqual(["b:1", "b:2", "b:3", "b:4", "b:5", "b:6"]);
    expect(view.entities[0]).toEqual({ key: "b:1", kind: "book", name: "Book 1", authors: ["Author 1"], covers: [null] });
    expect(JSON.parse(JSON.stringify(view))).toEqual(view);
  });

  it("openShelf: a missing pile resolves with its load error", async () => {
    await start();
    route = (path) => (path === "/api/shelves/gone" ? json(404, { error: "not_found" }) : null);
    const view = (await call("openShelf", { id: "gone" })) as ShelfView;
    expect(view).toMatchObject({ id: "gone", status: "error", loadError: "This pile doesn't exist or isn't yours.", round: null, entities: [] });
  });

  it("dispatch: a judge applies locally, pushes the pile, then the next prompt and the save", async () => {
    await start();
    const id = newId();
    await call("openShelf", { id });
    messages.length = 0;
    expect(await call("dispatch", { id, action: { t: "judge", a: "b:1", b: "b:2", r: "a" } })).toBe(true);
    const first = shelfPushes(id)[0];
    expect(first).toMatchObject({ id, status: "saving", thinking: true, canUndo: true, round: { prompt: null, count: 1, choices: 1 } });
    await vi.waitFor(() => expect(shelfPushes(id).at(-1)).toMatchObject({ status: "saved", thinking: false, round: { count: 1 } }));
    const last = shelfPushes(id).at(-1)!;
    expect(last.round?.prompt).not.toBeNull();
    expect(last.order.length + last.unplaced.length).toBe(6);
    expect(last.estimates["b:1"]).toEqual({ rank: expect.any(Number), lo: expect.any(Number), hi: expect.any(Number), mean: expect.any(Number), sd: expect.any(Number), suggested: expect.toBeOneOf([null, "S", "A", "B", "C", "D", "F"]), boundary: expect.any(Boolean) });
    expect(server.posts).toHaveLength(1);
    expect(server.posts[0].action).toEqual({ t: "judge", a: "b:1", b: "b:2", r: "a" });
  });

  it("dispatch: tiers and exclusions arrive as plain objects and arrays", async () => {
    await start();
    const id = newId();
    await call("openShelf", { id });
    expect(await call("dispatch", { id, action: { t: "tier", keys: ["b:3", "b:4"], tier: "S" } })).toBe(true);
    expect(await call("dispatch", { id, action: { t: "exclude", keys: ["b:6"] } })).toBe(true);
    const view = shelfPushes(id).at(-1)!;
    expect(view.tiers).toEqual({ "b:3": "S", "b:4": "S" });
    expect(view.tierOrder).toEqual(["b:3", "b:4"]);
    expect(view.excluded).toEqual(["b:6"]);
    expect(view.entities.map((e) => e.key)).not.toContain("b:6");
  });

  it("dispatch: refuses what does not apply now, and rejects what is not an action", async () => {
    await start();
    const id = newId();
    await call("openShelf", { id });
    // Not the pair on screen while the next one is being chosen: no prompt to answer.
    await call("dispatch", { id, action: { t: "judge", a: "b:1", b: "b:2", r: "a" } });
    expect(await call("dispatch", { id, action: { t: "judge", a: "b:1", b: "b:2", r: "b" } })).toBe(false);
    await expect(call("dispatch", { id, action: { t: "explode" } })).rejects.toMatchObject({ code: "bad_request" });
    await expect(call("dispatch", { action: { t: "skip", a: "b:1", b: "b:2" } })).rejects.toMatchObject({ code: "bad_request" });
  });

  it("undo: true when something was undone", async () => {
    await start();
    const id = newId();
    await call("openShelf", { id });
    expect(await call("undo", { id })).toBe(false);
    await call("dispatch", { id, action: { t: "exclude", keys: ["b:5"] } });
    expect(await call("undo", { id })).toBe(true);
    await vi.waitFor(() => expect(shelfPushes(id).at(-1)?.excluded).toEqual([]));
  });

  it("paginates and searches native library rows, pushes invalidation, and reads metadata separately", async () => {
    await start();
    route = (path, method) => path === "/api/library" && method === "GET" ? json(200, { books: libraryBooks, revision: 5, next: null }) : null;
    const first = await call("libraryPage", { unit: "book", query: "test writer" });
    expect(first).toMatchObject({ matches: 64, total: 64, next: 60, revision: 5, collections: ["books"] });
    expect((first as { rows: unknown[] }).rows).toHaveLength(60);
    const second = await call("libraryPage", { unit: "book", offset: 60 });
    expect(second).toMatchObject({ next: null, rows: [{ id: 61 }, { id: 62 }, { id: 63 }, { id: 64 }] });
    expect(sent.filter((x) => x.url === "/api/library")).toHaveLength(1);
    expect(pushes("libraryChanged")).not.toHaveLength(0);
    expect(await call("libraryDetail", { unit: "book", id: 3 })).toMatchObject({ row: { id: 3 }, book: { form: "novel" } });
    await expect(call("libraryPage", { unit: "book", limit: 1000 })).rejects.toMatchObject({ code: "bad_request" });
    await expect(call("libraryPage", { unit: "item" })).rejects.toMatchObject({ code: "bad_request" });
    await expect(call("libraryPage", { unit: "book", sort: "plays" })).rejects.toMatchObject({ code: "bad_request" });
  });

  it("discards a library response that belongs to the account that just signed out", async () => {
    await start();
    let finish: ((r: Response) => void) | undefined;
    route = (path) => path === "/api/library" ? new Promise<Response>((resolve) => { finish = resolve; }) : null;
    const read = call("libraryPage", { unit: "book" });
    const rejected = expect(read).rejects.toMatchObject({ code: "unauthorized" });
    await vi.waitFor(() => expect(finish).toBeDefined());
    signedIn = false;
    await call("me");
    finish!(json(200, { books: libraryBooks, revision: 5, next: null }));
    await rejected;
  });

  it("cannot edit missing books and refreshes the library after a refused write", async () => {
    await start();
    route = (path, method) => path !== "/api/library" ? null : method === "PATCH" ? json(422, { error: "invalid", message: "Refused" }) : json(200, { books: libraryBooks, revision: 5, next: null });
    await expect(call("updateBooks", { ids: [999], change: { kind: "form", value: null } })).rejects.toMatchObject({ code: "not_found" });
    await expect(call("updateBooks", { ids: [1], change: { kind: "form", value: null } })).rejects.toMatchObject({ code: "invalid" });
    expect(sent.filter((x) => x.url === "/api/library" && x.method === "GET")).toHaveLength(2);
    expect(sent.find((x) => x.url === "/api/library" && x.method === "PATCH")?.body).toEqual({ bookIds: [1], patch: { form: null } });
  });

  it("startRound and quickSkip: post the round and push it", async () => {
    await start();
    const id = newId();
    await call("openShelf", { id });
    server.round = { ...server.round, goal: "quick", prompt: null, quick: ["b:1", "b:2", "b:3"], quickIndex: 0 };
    expect(await call("startRound", { id, request: { goal: "quick" } })).toBeNull();
    expect(sent.find((s) => s.url === `/api/shelves/${id}/round`)?.body).toEqual({ goal: "quick" });
    expect(shelfPushes(id).at(-1)?.round).toMatchObject({ goal: "quick", quick: ["b:1", "b:2", "b:3"], quickIndex: 0 });
    server.round = { ...server.round, quickIndex: 1 };
    expect(await call("quickSkip", { id })).toBeNull();
    expect(sent.filter((s) => s.url === `/api/shelves/${id}/round`).at(-1)?.body).toEqual({ goal: "quick", quickIndex: 1 });
    expect(shelfPushes(id).at(-1)?.round?.quickIndex).toBe(1);
    await expect(call("startRound", { id, request: { goal: "forever" } })).rejects.toMatchObject({ code: "bad_request" });
  });

  it("reloadShelf: fetches again and pushes what the server has", async () => {
    await start();
    const id = newId();
    await call("openShelf", { id });
    server.externalAction({ t: "exclude", keys: ["b:2"] });
    expect(await call("reloadShelf", { id })).toBeNull();
    expect(shelfPushes(id).at(-1)?.excluded).toEqual(["b:2"]);
  });

  it("closeShelf: stops the pushes for that pile", async () => {
    await start();
    const id = newId();
    await call("openShelf", { id });
    expect(await call("closeShelf", { id })).toBeNull();
    messages.length = 0;
    await call("dispatch", { id, action: { t: "exclude", keys: ["b:5"] } });
    await new Promise((r) => setTimeout(r, 50));
    expect(shelfPushes(id)).toEqual([]);
  });

  it("toView: a pile still loading", () => {
    const snap = { ...makeSnapshot(), payload: null, projection: null, round: null, status: "loading" as const, entities: new Map(), active: [] };
    expect(toView("x", snap)).toMatchObject({ id: "x", name: "", question: "", unit: "book", status: "loading", entities: [], order: [], unplaced: [], estimates: {}, round: null });
  });

  it("toView: copy follows the pile's unit", () => {
    expect(toView("x", makeSnapshot({ unit: "show" })).copy).toEqual({ singular: "show", plural: "shows" });
  });
});

describe("sync", () => {
  it("hardcover: runs in the background and pushes its progress", async () => {
    await start();
    route = (path) => (path === "/api/sync" ? json(200, done(12)) : null);
    expect(await call("sync", { provider: "hardcover", start: true })).toBeNull();
    await vi.waitFor(() => expect(pushes("sync").at(-1)).toEqual({ type: "sync", provider: "hardcover", running: false, fetched: 12, error: null }));
    expect(pushes("sync")[0]).toEqual({ type: "sync", provider: "hardcover", running: true, fetched: null, error: null });
    expect(sent.find((s) => s.url === "/api/sync" && s.method === "POST")?.body).toEqual({ action: "start" });
  });

  it("trakt: resumes and reports an error", async () => {
    await start();
    route = (path) => (path === "/api/sync/trakt" ? json(200, { run: { id: "r", phase: "failed", fetched: 3, retry_at: null, error: "reconnect" }, done: false, lastSyncedAt: null }) : null);
    expect(await call("sync", { provider: "trakt", start: false })).toBeNull();
    await vi.waitFor(() => expect(pushes("sync").at(-1)).toEqual({ type: "sync", provider: "trakt", running: false, fetched: 3, error: "reconnect" }));
    expect(sent.find((s) => s.url === "/api/sync/trakt")?.body).toEqual({ action: "continue" });
  });
});

describe("importing on its own, as the website's shell does", () => {
  const never = (provider: "hardcover" | "trakt") => ({ ...me.connections[provider], state: "connected" as const, connected: true, lastSyncedAt: null });

  it("a first sign-in with Hardcover imports, then reloads the piles (the first import makes All read)", async () => {
    me = makeMe();
    me.connections.hardcover = never("hardcover");
    route = (path) => (path === "/api/sync" ? json(200, done(30)) : null);
    await start();
    await vi.waitFor(() => expect(pushes("sync").at(-1)).toEqual({ type: "sync", provider: "hardcover", running: false, fetched: 30, error: null }));
    const posted = sent.findIndex((s) => s.url === "/api/sync" && s.method === "POST");
    expect(sent[posted].body).toEqual({ action: "start" });
    await vi.waitFor(() => expect(sent.findLastIndex((s) => s.url === "/api/shelves")).toBeGreaterThan(posted));
  });

  it("a failing import is tried once, not again on every account reload", async () => {
    me = makeMe();
    me.connections.hardcover = never("hardcover");
    route = (path) => (path === "/api/sync" ? json(500, { error: "failed", message: "Hardcover is down" }) : null);
    await start();
    await vi.waitFor(() => expect(pushes("sync").at(-1)).toMatchObject({ running: false, error: "Hardcover is down" }));
    await call("me");
    await call("me");
    expect(sent.filter((s) => s.url === "/api/sync" && s.method === "POST")).toHaveLength(1);
  });

  it("a newly linked Trakt imports", async () => {
    me = makeMe();
    me.connections.trakt = never("trakt");
    route = (path) => (path === "/api/sync/trakt" ? json(200, done(8)) : null);
    await start();
    await vi.waitFor(() => expect(pushes("sync").filter((m) => m.provider === "trakt").at(-1)).toEqual({ type: "sync", provider: "trakt", running: false, fetched: 8, error: null }));
    expect(sent.find((s) => s.url === "/api/sync/trakt")?.body).toEqual({ action: "start" });
  });

  it("a recent import is only checked, and resumed if it was interrupted", async () => {
    await start();
    await vi.waitFor(() => expect(sent.some((s) => s.url === "/api/sync" && s.method === "GET")).toBe(true));
    expect(sent.some((s) => s.url === "/api/sync" && s.method === "POST")).toBe(false);
  });
});

describe("a 401 on the bridge page", () => {
  it("reports the error instead of moving the page to the landing page", async () => {
    const assign = vi.fn();
    signedIn = false;
    vi.stubGlobal("location", { pathname: "/native/bridge", assign });
    await expect(get("/api/shelves")).rejects.toBeInstanceOf(ApiError);
    expect(assign).not.toHaveBeenCalled();
    vi.stubGlobal("location", { pathname: "/library", assign });
    await expect(get("/api/shelves")).rejects.toMatchObject({ code: "unauthorized" });
    expect(assign).toHaveBeenCalledExactlyOnceWith("/");
  });
});
