// @vitest-environment jsdom
// Sorting within a tier: only that tier's pairs, whatever happens around the session.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetStoreAccount, setStoreAccount, shelfStore } from "@/client/store";
import type { EntityKey } from "@/domain/types";
import { FakeServer, installDomPolyfills } from "./ui-support";

installDomPolyfills();

let server: FakeServer;
let n = 0;
beforeEach(() => {
  server = new FakeServer();
  vi.stubGlobal("fetch", server.fetch);
  setStoreAccount("scoped-test");
});
afterEach(() => {
  resetStoreAccount();
  vi.unstubAllGlobals();
});

const IN_A = ["b:1", "b:2", "b:3"];
/** A store in a session within A, which holds b:1, b:2 and b:3. */
async function session(keys: EntityKey[] = IN_A) {
  server.externalAction({ t: "tier", keys, tier: "A", before: null });
  const store = shelfStore(`scoped-${++n}`);
  await settled(store);
  await store.startRound({ goal: "continue", compareTier: "A", fresh: true });
  expect(store.snapshot().round?.compareTier).toBe("A");
  return store;
}
const settled = (store: ReturnType<typeof shelfStore>, status = "saved") =>
  vi.waitFor(() => {
    expect(store.snapshot().payload).not.toBeNull();
    expect(store.snapshot().status).toBe(status);
    expect(store.snapshot().thinking).toBe(false);
  });
const answer = (store: ReturnType<typeof shelfStore>, r: "a" | "b" | "tie" = "a") => {
  const p = store.snapshot().round!.prompt!;
  return store.dispatch({ t: "judge", a: p.a, b: p.b, r });
};
const onlyFrom = (store: ReturnType<typeof shelfStore>, keys: EntityKey[]) => {
  const p = store.snapshot().round?.prompt;
  if (p) expect(keys).toEqual(expect.arrayContaining([p.a, p.b]));
  return p ?? null;
};

describe("a session within a tier", () => {
  it("runs out of pairs instead of borrowing from another tier", async () => {
    const store = await session(["b:1", "b:2"]);
    expect(onlyFrom(store, ["b:1", "b:2"])).not.toBeNull();
    answer(store);
    await settled(store);
    expect(store.snapshot().round?.prompt).toBeNull();
    expect(store.snapshot().round?.compareTier).toBe("A");
  });

  it("undoes only what was done in it", async () => {
    const store = await session();
    expect(store.snapshot().canUndo).toBe(true);
    expect(store.snapshot().canUndoSession).toBe(false);
    expect(store.dispatch({ t: "undo" }, { within: "A" })).toBe(false);
    const first = store.snapshot().round!.prompt;
    answer(store);
    await settled(store);
    expect(store.snapshot().canUndoSession).toBe(true);
    expect(store.dispatch({ t: "undo" }, { within: "A" })).toBe(true);
    await settled(store);
    expect(store.snapshot().round?.prompt).toEqual(first);
    expect(store.snapshot().canUndoSession).toBe(false);
    expect([...store.snapshot().state.tiers.values()]).toEqual(["A", "A", "A"]);
  });

  it("keeps to the tier through exclusions and moves, queued offline", async () => {
    const store = await session([...IN_A, "b:4"]);
    server.offline = true;
    const { a } = store.snapshot().round!.prompt!;
    store.dispatch({ t: "exclude", keys: [a] });
    await vi.waitFor(() => expect(store.snapshot().thinking).toBe(false));
    const left = [...IN_A, "b:4"].filter((k) => k !== a);
    const next = onlyFrom(store, left)!;
    store.dispatch({ t: "tier", keys: [next.a], tier: "B", before: null });
    await vi.waitFor(() => expect(store.snapshot().thinking).toBe(false));
    onlyFrom(store, left.filter((k) => k !== next.a));
    server.offline = false;
    window.dispatchEvent(new Event("online"));
    await settled(store);
    onlyFrom(store, left.filter((k) => k !== next.a));
  });

  it("replaces the pair when coming back to a page whose item moved elsewhere", async () => {
    const store = await session();
    const { a } = store.snapshot().round!.prompt!;
    // Another device moves it, and an older server build left the pair in place.
    const { round } = server;
    server.externalAction({ t: "tier", keys: [a], tier: "C", before: null });
    server.round = round;
    await store.refresh();
    await settled(store);
    expect(onlyFrom(store, IN_A.filter((k) => k !== a))).not.toBeNull();
  });

  it("never turns an answer into one outside the tier when another device starts over", async () => {
    const store = await session();
    const { a, b } = store.snapshot().round!.prompt!;
    server.startRound(null);
    server.round = { ...server.round, prompt: { a, b } }; // the same pair, by chance
    answer(store);
    await settled(store, "conflict");
    expect(server.events.filter((e) => e.action.t === "judge")).toHaveLength(0);
    expect(store.snapshot().aside).toEqual([{ a, b, r: "a", within: "A", ready: true }]);
    expect(store.snapshot().round?.compareTier ?? null).toBeNull();
    store.keepAside();
    await settled(store);
    expect(server.events.filter((e) => e.action.t === "judge")).toHaveLength(1);
    expect(server.posts.at(-1)).toMatchObject({ within: "A", reviewed: true });
  });

  it("can't keep an answer about an item that has left the tier", async () => {
    const store = await session();
    const { a } = store.snapshot().round!.prompt!;
    server.externalAction({ t: "tier", keys: [a], tier: null, before: null });
    answer(store);
    await settled(store, "conflict");
    expect(store.snapshot().aside.map((x) => x.ready)).toEqual([false]);
  });

  it("leaves an order you arranged by hand alone", async () => {
    server.externalAction({ t: "place", keys: ["b:6"], position: 1, order: ["b:6", "b:3", "b:2", "b:1"], targets: { "b:6": 1, "b:3": 0.5, "b:2": 0, "b:1": -0.5 } });
    const store = await session();
    answer(store);
    expect(store.snapshot().state.manualOrder).toEqual(["b:6", "b:3", "b:2", "b:1"]);
    await settled(store);
    expect(store.snapshot().state.manualOrder).toEqual(["b:6", "b:3", "b:2", "b:1"]);
    expect(store.snapshot().state.judgments).toHaveLength(1);
  });
});
