// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pairId } from "@/domain/events";
import { compute } from "@/client/compute";
import { bindAccount, clearAllPending, loadPending, savePending } from "@/client/pending";
import { dropStore, resetStoreAccount, setIdentityLoader, setStoreAccount, shelfStore } from "@/client/store";
import { loadMe, type Me } from "@/client/library";
import { FakeServer, installDomPolyfills } from "./ui-support";

vi.mock("@/client/compute", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/client/compute")>();
  return { ...actual, compute: vi.fn(actual.compute) };
});

installDomPolyfills();

const ACCOUNT = "acct-test";
let server: FakeServer;
let n = 0;
const newId = () => `shelf-${++n}`;

beforeEach(async () => {
  server = new FakeServer();
  vi.stubGlobal("fetch", server.fetch);
  setStoreAccount(ACCOUNT);
  localStorage.clear();
  const actual = await vi.importActual<typeof import("@/client/compute")>("@/client/compute");
  vi.mocked(compute).mockReset().mockImplementation(actual.compute);
});

afterEach(() => {
  server.offline = false;
  vi.unstubAllGlobals();
});

/** A store that has finished loading and computing its first projection. */
const ready = (id = newId()) => readyAs(id, "saved");
async function readyAs(id: string, status: "saved" | "conflict") {
  const store = shelfStore(id);
  await vi.waitFor(() => {
    const s = store.snapshot();
    expect(s.payload).not.toBeNull();
    expect(s.status).toBe(status);
  });
  return { store, id };
}

const judge = { t: "judge", a: "b:1", b: "b:2", r: "a" } as const;

describe("shelf store", () => {
  it("applies a judgment optimistically, picks a new pair, and saves once", async () => {
    const { store, id } = await ready();
    expect(store.snapshot().round?.prompt).toEqual({ a: "b:1", b: "b:2" });

    expect(store.dispatch({ ...judge })).toBe(true);
    const now = store.snapshot();
    expect(now.state.judgments).toHaveLength(1);
    expect(now.round?.prompt).toBeNull();
    expect(now.thinking).toBe(true);

    await vi.waitFor(() => {
      const s = store.snapshot();
      expect(s.round?.prompt).not.toBeNull();
      expect(s.thinking).toBe(false);
      expect(pairId(s.round!.prompt!.a, s.round!.prompt!.b)).not.toBe(pairId("b:1", "b:2"));
    });
    await vi.waitFor(() => expect(store.snapshot().status).toBe("saved"));

    expect(server.posts).toHaveLength(1);
    const next = store.snapshot().round!.prompt;
    expect(server.posts[0].action).toEqual(judge);
    expect(server.posts[0].nextPrompt).toEqual(next);
    expect(server.posts[0].actionId).toBe(store.snapshot().events.find((e) => e.action.t === "judge")!.actionId);
    expect(server.events).toHaveLength(1);
    await vi.waitFor(async () => expect(await loadPending(ACCOUNT, id)).toEqual([]));
  });

  it("suppresses a second vote before the next pair arrives", async () => {
    const { store } = await ready();
    expect(store.dispatch({ ...judge })).toBe(true);
    expect(store.dispatch({ t: "judge", a: "b:1", b: "b:2", r: "b" })).toBe(false);
    await vi.waitFor(() => expect(store.snapshot().status).toBe("saved"));
    expect(server.posts).toHaveLength(1);
    expect(store.snapshot().state.judgments).toHaveLength(1);
  });

  it("keeps an unsent action in IndexedDB while offline and flushes it when back online", async () => {
    const { store, id } = await ready();
    server.offline = true;
    store.dispatch({ ...judge });
    await vi.waitFor(() => expect(store.snapshot().status).toBe("offline"));
    const pending = await loadPending(ACCOUNT, id);
    expect(pending).toHaveLength(1);
    expect(pending[0].action).toEqual(judge);
    expect(server.events).toHaveLength(0);
    expect(store.snapshot().state.judgments).toHaveLength(1);

    server.offline = false;
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(store.snapshot().status).toBe("saved"));
    expect(server.events).toHaveLength(1);
    expect(server.posts).toHaveLength(1);
    await vi.waitFor(async () => expect(await loadPending(ACCOUNT, id)).toEqual([]));
  });

  describe("reload recovery", () => {
    const item = () => ({ actionId: crypto.randomUUID(), action: { t: "judge" as const, a: "b:1", b: "b:2", r: "b" as const }, nextPrompt: { a: "b:3", b: "b:4" }, at: Date.now() });

    it("re-sends a pending action stored for this account and shelf, once", async () => {
      const id = newId();
      const p = item();
      await savePending(ACCOUNT, id, [p]);
      const store = shelfStore(id);
      await vi.waitFor(() => expect(server.events).toHaveLength(1));
      await vi.waitFor(() => expect(store.snapshot().status).toBe("saved"));
      expect(server.events[0].actionId).toBe(p.actionId);
      expect(server.posts).toHaveLength(1);
      expect(server.posts[0].nextPrompt).toEqual(p.nextPrompt);
      expect(store.snapshot().state.judgments).toHaveLength(1);
      expect(store.snapshot().round?.prompt).toEqual(p.nextPrompt);
      await vi.waitFor(async () => expect(await loadPending(ACCOUNT, id)).toEqual([]));
    });

    it("does not apply it twice when the server already has it (visible in the load)", async () => {
      const id = newId();
      const p = item();
      server.hold(p.actionId, p.action, p.nextPrompt);
      await savePending(ACCOUNT, id, [p]);
      const store = shelfStore(id);
      await vi.waitFor(() => expect(store.snapshot().payload).not.toBeNull());
      await vi.waitFor(() => expect(store.snapshot().status).toBe("saved"));
      expect(store.snapshot().state.judgments).toHaveLength(1);
      expect(server.events).toHaveLength(1);
      expect(server.posts).toHaveLength(0);
    });

    it("treats a duplicate acknowledgement as done (the first response was lost)", async () => {
      const id = newId();
      const p = item();
      server.hold(p.actionId, p.action, p.nextPrompt);
      server.hideEventsOnNextGet = true;
      await savePending(ACCOUNT, id, [p]);
      const store = shelfStore(id);
      await vi.waitFor(() => expect(server.posts).toHaveLength(1));
      await vi.waitFor(() => expect(store.snapshot().status).toBe("saved"));
      expect(store.snapshot().state.judgments).toHaveLength(1);
      expect(store.snapshot().events.filter((e) => e.actionId === p.actionId)).toHaveLength(1);
      expect(server.events).toHaveLength(1);
      expect(store.snapshot().payload?.shelf.revision).toBe(server.revision);
      await vi.waitFor(async () => expect(await loadPending(ACCOUNT, id)).toEqual([]));
    });

    it("ignores pending items stored for another account", async () => {
      const id = newId();
      await savePending("someone-else", id, [item()]);
      const { store } = await ready(id);
      expect(store.snapshot().state.judgments).toHaveLength(0);
      expect(server.posts).toHaveLength(0);
    });
  });

  it("resyncs after a conflict, sets aside the stale comparison and still lands a pending tier", async () => {
    const { store } = await ready();
    server.externalAction({ t: "tier", keys: ["b:6"], tier: "S", before: null });
    expect(server.revision).toBe(1);

    store.dispatch({ ...judge });
    store.dispatch({ t: "tier", keys: ["b:5"], tier: "B", before: null });

    await vi.waitFor(() => {
      expect(server.events.some((e) => e.action.t === "tier" && e.action.keys[0] === "b:5")).toBe(true);
    });
    await vi.waitFor(() => expect(store.snapshot().staleCount).toBe(1));
    // Kept on this device until it is saved or discarded.
    await vi.waitFor(async () => expect((await loadPending(ACCOUNT, store.id)).map((p) => [p.action, p.aside])).toEqual([[judge, true]]));

    const s = store.snapshot();
    expect(s.status).toBe("conflict");
    expect(s.message).toMatch(/1 comparison/);
    expect(server.events.some((e) => e.action.t === "judge")).toBe(false);
    expect(s.state.judgments).toHaveLength(0);
    expect(s.state.tiers.get("b:5")).toBe("B");
    expect(s.state.tiers.get("b:6")).toBe("S");
    expect(s.payload?.shelf.revision).toBe(server.revision);

    store.dismissConflict();
    expect(store.snapshot().staleCount).toBe(0);
    expect(store.snapshot().status).toBe("saved");
    await vi.waitFor(async () => expect(await loadPending(ACCOUNT, store.id)).toEqual([]));
  });

  it("can save a comparison a conflict set aside, even after a reload, unless one of its items has gone", async () => {
    const { store } = await ready();
    server.externalAction({ t: "tier", keys: ["b:6"], tier: "S", before: null });
    store.dispatch({ ...judge });
    await vi.waitFor(() => expect(store.snapshot().aside).toEqual([{ a: "b:1", b: "b:2", r: "a", within: null, ready: true }]));
    // A new page finds it again.
    dropStore(store.id);
    const { store: again } = await readyAs(store.id, "conflict");
    expect(again.snapshot().staleCount).toBe(1);
    const { prompt } = again.snapshot().round!;
    again.keepAside();
    await vi.waitFor(() => expect(again.snapshot().status).toBe("saved"));
    expect(server.events.filter((e) => e.action.t === "judge")).toHaveLength(1);
    expect(again.snapshot().staleCount).toBe(0);
    expect(server.posts.at(-1)!.reviewed).toBe(true);
    // It answered the pair that was still on screen, so the next one follows.
    expect(server.round.prompt).not.toEqual(prompt);

    server.externalAction({ t: "exclude", keys: [server.round.prompt!.a] });
    const { prompt: gone } = again.snapshot().round!;
    again.dispatch({ t: "judge", a: gone!.a, b: gone!.b, r: "a" });
    await vi.waitFor(() => expect(again.snapshot().aside.map((x) => x.ready)).toEqual([false]));
    again.keepAside();
    await vi.waitFor(() => expect(again.snapshot().status).toBe("saved"));
    expect(server.events.filter((e) => e.action.t === "judge")).toHaveLength(1);
  });

  it("puts the last pair back when undone before it was sent", async () => {
    const { store } = await ready();
    server.offline = true;
    store.dispatch({ ...judge });
    await vi.waitFor(() => expect(store.snapshot().round?.prompt).not.toBeNull());
    expect(store.dispatch({ t: "undo" })).toBe(true);
    expect(store.snapshot().round?.prompt).toEqual({ a: "b:1", b: "b:2" });
    expect(store.snapshot().round?.count).toBe(0);
    expect(store.snapshot().thinking).toBe(false);
  });

  it("refresh takes another device's changes once nothing is queued, and keeps the pile when offline", async () => {
    const { store } = await ready();
    server.externalAction({ t: "tier", keys: ["b:6"], tier: "S", before: null });
    await store.refresh();
    expect(store.snapshot().state.tiers.get("b:6")).toBe("S");
    server.offline = true;
    await store.refresh();
    expect(store.snapshot().loadError).toBeNull();
    expect(store.snapshot().status).toBe("saved");
  });

  it("does not let an older recompute overwrite a newer projection", async () => {
    const { store } = await ready();
    const actual = await vi.importActual<typeof import("@/client/compute")>("@/client/compute");
    const held: (() => void)[] = [];
    vi.mocked(compute).mockImplementation((req, emit) => {
      held.push(() => actual.compute(req, emit));
    });

    store.dispatch({ ...judge }); // recompute #1 (also plans the next pair)
    store.dispatch({ t: "tier", keys: ["b:3"], tier: "S", before: null }); // recompute #2
    await vi.waitFor(() => expect(held).toHaveLength(2));

    held[1](); // the newer result arrives first
    const newer = store.snapshot().projection!;
    expect(newer.estimates["b:3"].placed).toBe(true);
    expect(newer.estimates["b:1"].placed).toBe(true);

    held[0](); // then the stale one
    const after = store.snapshot();
    expect(after.projection!.revision).toBe(newer.revision);
    expect(after.projection!.estimates["b:3"].placed).toBe(true);
    expect(after.projection).toEqual(newer);
    // The older plan still supplies the next pair, which unblocks the write.
    expect(after.round?.prompt).not.toBeNull();
    await vi.waitFor(() => expect(store.snapshot().status).toBe("saved"));
    expect(server.events.map((e) => e.action.t)).toEqual(["judge", "tier"]);
  });
});

describe("account separation", () => {
  it("clears queued work when a different reader signs in, and keeps it for the same one", async () => {
    await bindAccount("a");
    await savePending("a", "x", [{ actionId: crypto.randomUUID(), action: { t: "undo" }, nextPrompt: null, at: 1 }]);
    await bindAccount("a");
    expect(await loadPending("a", "x")).toHaveLength(1);
    await bindAccount("b");
    expect(await loadPending("a", "x")).toEqual([]);
    expect(localStorage.getItem("bs_account")).toBe("b");
  });
});

describe("stable account binding", () => {
  const item = () => ({ actionId: crypto.randomUUID(), action: { t: "undo" as const }, nextPrompt: null, at: 1 });
  const ID = "00000000-0000-4000-8000-00000000c0de";
  const me = (hardcover: Partial<Me["connections"]["hardcover"]>): Me => ({
    account: { id: ID, username: "reader", grantLost: false, lastSyncedAt: null, libraryRevision: 1, recentAuth: false },
    connections: {
      hardcover: { available: true, state: "connected", connected: true, username: "reader", lastSyncedAt: null, ...hardcover },
      trakt: { available: false, state: "none", connected: false, username: null, lastSyncedAt: null },
    },
    passkeys: [],
    publishing: true,
  });
  beforeEach(() => clearAllPending());
  /** /api/me and /api/shelves on top of the fake shelf server. */
  function serve(m: Me, shelves: string[]) {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost").pathname;
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      if (path === "/api/me") return json(m);
      if (path === "/api/shelves") return json({ shelves: shelves.map((id) => ({ id })) });
      return server.fetch(input, init);
    });
  }

  it("moves legacy username-keyed work for the matching Hardcover owner's own piles only", async () => {
    localStorage.setItem("bs_account", "reader");
    await savePending("reader", "p1", [item()]);
    await savePending("reader", "p2", [item()]);
    await savePending("someone", "p1", [item()]);
    serve(me({}), ["p1"]);
    await loadMe(true);
    expect(await loadPending(ID, "p1")).toHaveLength(1);
    expect(await loadPending("reader", "p1")).toEqual([]);
    expect(await loadPending("reader", "p2")).toEqual([]);
    expect(await loadPending(ID, "p2")).toEqual([]);
    expect(await loadPending("someone", "p1")).toEqual([]);
    expect(localStorage.getItem("bs_account")).toBe(ID);
  });

  it("never replays legacy work into an account that is not its Hardcover owner", async () => {
    localStorage.setItem("bs_account", "reader");
    await savePending("reader", "p1", [item()]);
    serve(me({ username: "someone-else" }), ["p1"]);
    await loadMe(true);
    expect(await loadPending(ID, "p1")).toEqual([]);
    expect(await loadPending("reader", "p1")).toEqual([]);

    localStorage.setItem("bs_account", "reader");
    await savePending("reader", "p1", [item()]);
    serve(me({ state: "disconnected", connected: false }), ["p1"]);
    await loadMe(true);
    expect(await loadPending(ID, "p1")).toEqual([]);
  });

  it("separates pile caches by account and drops them on a switch", async () => {
    const id = newId();
    setStoreAccount("account-a");
    const a = shelfStore(id);
    await vi.waitFor(() => expect(a.snapshot().status).toBe("saved"));
    await savePending("account-a", id, [{ actionId: crypto.randomUUID(), action: { t: "judge", a: "b:1", b: "b:2", r: "a" }, nextPrompt: null, at: 1 }]);
    setStoreAccount("account-b");
    const b = shelfStore(id);
    expect(b).not.toBe(a);
    await vi.waitFor(() => expect(b.snapshot().status).toBe("saved"));
    expect(b.snapshot().state.judgments).toHaveLength(0);
    expect(server.posts).toHaveLength(0);
  });

  it("waits for the signed-in identity instead of queueing anonymously", async () => {
    resetStoreAccount();
    setIdentityLoader(async () => undefined);
    const lost = shelfStore(newId());
    await vi.waitFor(() => expect(lost.snapshot().loadError).not.toBeNull());
    expect(server.gets).toBe(0);
    expect(lost.dispatch({ ...judge })).toBe(false);

    const id = newId();
    await savePending(ACCOUNT, id, [{ actionId: crypto.randomUUID(), action: { t: "judge", a: "b:1", b: "b:2", r: "b" }, nextPrompt: { a: "b:3", b: "b:4" }, at: 1 }]);
    setIdentityLoader(async () => setStoreAccount(ACCOUNT));
    const store = shelfStore(id);
    await vi.waitFor(() => expect(server.events).toHaveLength(1));
    await vi.waitFor(() => expect(store.snapshot().status).toBe("saved"));
  });
});
