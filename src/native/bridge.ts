"use client";
// The native bridge (docs/native-bridge.md). The iOS app renders its main screens natively and keeps
// this page open in a hidden web view on the site's origin: the app calls
// `window.swipesortBridge.call(name, args)`, and the page answers from the same client stores the
// website uses (pile store, offline queue, engine worker, cookies, passkeys) and pushes changes back
// through the app's script message handler. Everything that crosses is plain JSON in the shapes the
// contract names; this file is the only place that converts to them.

import { useEffect } from "react";
import { ApiError, get, OfflineError, patch, post } from "@/client/api";
import { currentMe, forgetMe, handednessOf, loadMe, onLibraryChange, onMeChange, type Connection, type Me, type ProviderId } from "@/client/library";
import { postNative } from "@/client/native";
import { PasskeyError, runPasskey, type PasskeyPurpose } from "@/client/passkeys";
import { forgetAccount } from "@/client/pending";
import { freshShelves, onShelvesChange, reloadShelves, shelvesState, type ShelfSummary } from "@/client/shelves";
import { linkOutcome, signInOutcome } from "@/client/signin";
import { autoSyncAll, clientSources, syncedSources, type SyncState } from "@/client/sources";
import { resetStoreAccount, shelfStore, type SaveStatus, type ShelfSnapshot } from "@/client/store";
import { Action, RoundRequest, TierValue, type CoverImage, type Entity, type Goal, type Tier, type Unit } from "@/domain/types";
import { isProvider, PROVIDER_IDS, type SourceId } from "@/domain/registry";
import { copyForUnit } from "@/ui/copy";
import { libraryPage, libraryDetail, updateBooks } from "./library";

export const BRIDGE_VERSION = 1;

/** What an app that doesn't say which units it knows can decode: the ones there were before it could say. Never add to it. */
const LEGACY_UNITS: readonly string[] = ["book", "movie", "show", "season", "episode", "item"] satisfies Unit[];

// ---------------------------------------------------------------------------------------- shapes

export type WireConnection = { available: boolean; state: Connection["state"]; username: string | null; lastSyncedAt: string | null };
export type WireMe = {
  account: { id: string; username: string; displayName: string | null; handedness: "left" | "right"; recentAuth: boolean };
  connections: { hardcover: WireConnection; trakt: WireConnection };
  passkeys: { id: string; createdAt: string; lastUsedAt: string | null }[];
};
export type WireCover = { url: string; color: string | null; width: number | null; height: number | null } | null;
export type WireEntity = { key: string; kind: Entity["kind"]; name: string; authors: string[]; covers: WireCover[] };
export type WireShelfSummary = {
  id: string;
  unit: Unit;
  name: string;
  question: string;
  lastActiveAt: string;
  size: number;
  placed: number;
  unplaced: number;
  judgments: number;
  top: WireEntity[];
  preview: boolean;
  shared: boolean;
};
export type ShelfView = {
  id: string;
  name: string;
  question: string;
  unit: Unit;
  copy: { singular: string; plural: string };
  status: SaveStatus;
  message: string | null;
  loadError: string | null;
  staleCount: number;
  thinking: boolean;
  canUndo: boolean;
  /** Undo inside a session within a tier (`undo` with `within`), which stops where the session began. */
  canUndoSession: boolean;
  /** Comparisons a conflict set aside (`staleCount` of them) that `keepAside` can still save. */
  keepable: number;
  entities: WireEntity[];
  order: string[];
  unplaced: string[];
  estimates: Record<string, { rank: number; lo: number; hi: number; mean: number; sd: number; suggested: Tier | null; boundary: boolean }>;
  tiers: Record<string, Tier>;
  tierOrder: string[];
  excluded: string[];
  round: null | {
    goal: Goal;
    prompt: { a: string; b: string } | null;
    count: number;
    choices: number;
    skips: number;
    recap: { choices: number; skips: number; moved: number } | null;
    quick: string[];
    quickIndex: number;
    /** A Continue round within one tier, or null. */
    compareTier: Tier | null;
  };
  /** Legacy: builds before endless rounds require it. Rounds no longer end after this many prompts. */
  roundLength: 10;
};
export type SyncPush = { type: "sync"; provider: SourceId; running: boolean; fetched: number | null; error: string | null };

const connection = (c: Connection | undefined): WireConnection => ({
  available: c?.available ?? false,
  state: c?.state ?? "none",
  username: c?.username ?? null,
  lastSyncedAt: c?.lastSyncedAt ?? null,
});

export function toMe(me: Me): WireMe {
  return {
    account: { id: me.account.id, username: me.account.username, displayName: me.account.displayName ?? null, handedness: handednessOf(me), recentAuth: !!me.account.recentAuth },
    connections: { hardcover: connection(me.connections?.hardcover), trakt: connection(me.connections?.trakt) },
    passkeys: (me.passkeys ?? []).map((p) => ({ id: p.id, createdAt: p.createdAt, lastUsedAt: p.lastUsedAt ?? null })),
  };
}

const cover = (c: CoverImage | null | undefined): WireCover => (c ? { url: c.url, color: c.color ?? null, width: c.width ?? null, height: c.height ?? null } : null);

export const toEntity = (e: Pick<Entity, "key" | "kind" | "name" | "authors" | "covers">): WireEntity => ({
  key: e.key,
  kind: e.kind,
  name: e.name,
  authors: [...e.authors],
  covers: e.covers.map(cover),
});

export function toSummary(s: ShelfSummary): WireShelfSummary {
  return {
    id: s.id,
    unit: s.unit,
    name: s.name,
    question: s.question,
    lastActiveAt: s.lastActiveAt,
    size: s.size,
    placed: s.placed,
    unplaced: s.unplaced,
    judgments: s.judgments,
    top: s.top.map(toEntity),
    preview: s.preview,
    shared: s.shared,
  };
}

/** A pile store's snapshot as the app sees it: Maps and Sets become objects and arrays. */
export function toView(id: string, snap: ShelfSnapshot): ShelfView {
  const p = snap.payload;
  const unit: Unit = p?.unit ?? "book";
  const c = copyForUnit(unit);
  const proj = snap.projection;
  const r = snap.round;
  const estimates: ShelfView["estimates"] = {};
  for (const [key, e] of Object.entries(proj?.estimates ?? {})) estimates[key] = { rank: e.rank, lo: e.lo, hi: e.hi, mean: e.mean, sd: e.sd, suggested: e.suggested, boundary: e.boundary };
  return {
    id,
    name: p?.shelf.name ?? "",
    question: p?.shelf.question ?? "",
    unit,
    copy: { singular: c.singular, plural: c.plural },
    status: snap.status,
    message: snap.message,
    loadError: snap.loadError,
    staleCount: snap.staleCount,
    thinking: snap.thinking,
    canUndo: snap.canUndo,
    canUndoSession: snap.canUndoSession,
    keepable: snap.aside.filter((x) => x.ready).length,
    entities: snap.active.flatMap((k) => {
      const e = snap.entities.get(k);
      return e ? [toEntity(e)] : [];
    }),
    order: [...(proj?.order ?? [])],
    unplaced: [...(proj?.unplaced ?? [])],
    estimates,
    tiers: Object.fromEntries(snap.state.tiers),
    tierOrder: [...snap.state.tierOrder],
    excluded: [...snap.state.excluded],
    round: r
      ? {
          goal: r.goal,
          prompt: r.prompt ? { a: r.prompt.a, b: r.prompt.b } : null,
          count: r.count,
          choices: r.choices,
          skips: r.skips,
          recap: r.recap ? { choices: r.recap.choices, skips: r.recap.skips, moved: r.recap.moved } : null,
          quick: [...r.quick],
          quickIndex: r.quickIndex,
          compareTier: r.compareTier ?? null,
        }
      : null,
    roundLength: 10,
  };
}

const syncPush = (provider: SourceId, s: SyncState): SyncPush => ({
  type: "sync",
  provider,
  running: s.running,
  fetched: s.status?.run?.fetched ?? null,
  error: s.error,
});

// ---------------------------------------------------------------------------------------- errors

/**
 * What a failed call throws: an Error with a `code` (docs/native-bridge.md). Its `name` is the code
 * too, so the message WebKit hands the app (`WKJavaScriptExceptionMessage`) reads `<code>: <message>`.
 */
export class BridgeError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = code;
  }
}

function bridgeError(e: unknown): BridgeError {
  if (e instanceof BridgeError) return e;
  if (e instanceof ApiError) return new BridgeError(e.code, e.message);
  if (e instanceof OfflineError) return new BridgeError("offline", "You appear to be offline.");
  if (e instanceof PasskeyError) return new BridgeError(e.code, e.message);
  return new BridgeError("failed", e instanceof Error ? e.message : "Something went wrong.");
}

type Args = Record<string, unknown>;

function idOf(args: Args): string {
  if (typeof args.id !== "string" || !args.id) throw new BridgeError("bad_request", "id must be a pile id.");
  return args.id;
}

function providerOf(args: Args): ProviderId {
  const id = typeof args.provider === "string" ? args.provider : null;
  if (!isProvider(id)) throw new BridgeError("bad_request", `provider must be ${PROVIDER_IDS.join(" or ")}.`);
  return id;
}

function unitsOf(args: Args): readonly string[] {
  if (args.units == null) return LEGACY_UNITS;
  if (!Array.isArray(args.units) || args.units.some((u) => typeof u !== "string")) throw new BridgeError("bad_request", "units must be a list of unit names.");
  return args.units;
}

// ---------------------------------------------------------------------------------------- state

type BridgeState = {
  /** Unsubscribes for the piles the app has open (it gets a `shelf` push for each change). */
  open: Map<string, () => void>;
  /** The app asked for the pile list: push it whenever it reloads. */
  pushShelves: boolean;
  /** The units the app can decode: piles of any other unit are never sent. */
  units: readonly string[];
  /** The last of each push, so an unchanged value is not sent twice. */
  last: Map<string, string>;
  /** The account the open piles belong to. */
  account: string | null;
  /** The Hardcover import was running at its last change. */
  syncing: boolean;
  teardown: (() => void)[];
};

let bridge: BridgeState | null = null;

function push(message: { type: string } & Record<string, unknown>, dedupeKey?: string) {
  if (dedupeKey && bridge) {
    const json = JSON.stringify(message);
    if (bridge.last.get(dedupeKey) === json) return;
    bridge.last.set(dedupeKey, json);
  }
  void postNative(message);
}

/** The units the app can decode, for anything else that would name one. */
export const appUnits = (): readonly string[] => bridge?.units ?? LEGACY_UNITS;

const summaries = (shelves: ShelfSummary[], units: readonly string[]) => shelves.filter((s) => units.includes(s.unit)).map(toSummary);

function closeAll() {
  if (!bridge) return;
  for (const off of bridge.open.values()) off();
  bridge.open.clear();
}

/** Resolve once the store has loaded its pile (or failed to). */
function loaded(store: ReturnType<typeof shelfStore>): Promise<void> {
  return new Promise((resolve) => {
    let off: (() => void) | null = null;
    let done = false;
    const check = () => {
      const s = store.snapshot();
      if (done || (!s.payload && !s.loadError)) return;
      done = true;
      off?.();
      resolve();
    };
    off = store.subscribe(check);
    check();
  });
}

/** Sign-out cleanup on this page, which stays open: the queue, the pile stores, the account. */
async function forgetLocally() {
  await forgetAccount();
  resetStoreAccount();
  closeAll();
  forgetMe();
}

// ---------------------------------------------------------------------------------------- calls

const PASSKEY_PURPOSES: PasskeyPurpose[] = ["login", "create", "add"];

const calls: Record<string, (args: Args) => Promise<unknown>> = {
  async me() {
    const me = await loadMe(true);
    if (me) return toMe(me);
    // loadMe hides why it failed: tell signed out from offline.
    try {
      await get("/api/me");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        if (currentMe()) await forgetLocally();
        return null;
      }
      const cached = currentMe();
      if (cached) return toMe(cached);
      throw e;
    }
    // It answered this time.
    const again = await loadMe(true);
    return again ? toMe(again) : null;
  },

  async shelves(args) {
    const units = unitsOf(args);
    if (bridge) Object.assign(bridge, { pushShelves: true, units });
    await freshShelves();
    const { shelves, error } = shelvesState();
    if (!shelves) throw new BridgeError("load_failed", error ?? "Your piles couldn't be loaded.");
    return summaries(shelves, units);
  },

  async openShelf(args) {
    const id = idOf(args);
    const store = shelfStore(id);
    if (bridge && !bridge.open.has(id)) {
      let seen = store.snapshot();
      bridge.open.set(
        id,
        store.subscribe(() => {
          const snap = store.snapshot();
          if (snap === seen) return;
          seen = snap;
          push({ type: "shelf", id, view: toView(id, snap) });
        }),
      );
    }
    await loaded(store);
    return toView(id, store.snapshot());
  },

  async closeShelf(args) {
    const id = idOf(args);
    bridge?.open.get(id)?.();
    bridge?.open.delete(id);
    return null;
  },

  async dispatch(args) {
    const id = idOf(args);
    const parsed = Action.safeParse(args.action);
    if (!parsed.success) throw new BridgeError("bad_request", "action is not a valid action.");
    return shelfStore(id).dispatch(parsed.data);
  },

  libraryPage,
  libraryDetail,
  updateBooks,

  async startRound(args) {
    const id = idOf(args);
    const parsed = RoundRequest.safeParse(args.request);
    if (!parsed.success) throw new BridgeError("bad_request", "request is not a valid round request.");
    await shelfStore(id).startRound(parsed.data);
    return null;
  },

  async quickSkip(args) {
    await shelfStore(idOf(args)).quickSkip();
    return null;
  },

  async undo(args) {
    const within = TierValue.optional().safeParse(args.within ?? undefined);
    if (!within.success) throw new BridgeError("bad_request", "within must be a tier.");
    return shelfStore(idOf(args)).dispatch({ t: "undo" }, { within: within.data });
  },

  async keepAside(args) {
    shelfStore(idOf(args)).keepAside();
    return null;
  },

  async discardAside(args) {
    shelfStore(idOf(args)).dismissConflict();
    return null;
  },

  async reloadShelf(args) {
    await shelfStore(idOf(args)).reload();
    return null;
  },

  async sync(args) {
    void clientSources[providerOf(args)].sync?.run(args.start === true);
    return null;
  },

  async signIn(args) {
    const outcome = await signInOutcome(providerOf(args));
    if (outcome !== "ok") return outcome;
    return (await loadMe(true)) ? "signedIn" : "failed";
  },

  async link(args) {
    const outcome = await linkOutcome(providerOf(args));
    if (outcome !== "ok") return outcome;
    await loadMe(true);
    return "linked";
  },

  async passkey(args) {
    const purpose = args.purpose as PasskeyPurpose;
    if (!PASSKEY_PURPOSES.includes(purpose)) throw new BridgeError("bad_request", "purpose must be login, create or add.");
    try {
      await runPasskey(purpose);
    } catch (e) {
      return e instanceof PasskeyError ? e.code : "failed";
    }
    await loadMe(true);
    return "ok";
  },

  async signOut() {
    try {
      await post("/api/logout");
    } catch {
      /* the cookie may already be gone; forget the account anyway */
    }
    await forgetLocally();
    return null;
  },

  async setDisplayName(args) {
    if (args.name !== null && typeof args.name !== "string") throw new BridgeError("bad_request", "name must be a string or null.");
    const displayName = typeof args.name === "string" ? args.name.trim() || null : null;
    await patch<{ displayName: string | null }>("/api/account", { displayName });
    await loadMe(true);
    return null;
  },

  async setHandedness(args) {
    if (args.handedness !== "left" && args.handedness !== "right") throw new BridgeError("bad_request", "handedness must be \"left\" or \"right\".");
    await patch<{ handedness: "left" | "right" }>("/api/account", { handedness: args.handedness });
    await loadMe(true);
    return null;
  },
};

export type BridgeCall = keyof typeof calls;

export type SwipesortBridge = { call(name: string, args?: Args | null): Promise<unknown> };

declare global {
  interface Window {
    swipesortBridge?: SwipesortBridge;
  }
}

// ---------------------------------------------------------------------------------------- install

/**
 * Installs `window.swipesortBridge`, starts the pushes and tells the app it is ready. Idempotent:
 * a second call keeps the first bridge. Returns `uninstallBridge`.
 */
export function installBridge(): () => void {
  if (typeof window === "undefined") return () => {};
  if (bridge) return uninstallBridge;
  const state: BridgeState = { open: new Map(), pushShelves: false, units: LEGACY_UNITS, last: new Map(), account: null, syncing: false, teardown: [] };
  bridge = state;

  let libraryRevision = 0;
  state.teardown.push(
    onLibraryChange(() => push({ type: "libraryChanged", revision: ++libraryRevision }, "library")),
    onMeChange(() => {
      const me = currentMe();
      const id = me?.account.id ?? null;
      // Another account (or none): the open piles belonged to the last one.
      if (state.account && state.account !== id) closeAll();
      state.account = id;
      push({ type: "me", me: me ? toMe(me) : null }, "me");
      // Import as the website's shell does: on first sign-in or link, when a day old, or to resume.
      autoSyncAll(me);
    }),
    onShelvesChange(() => {
      const { shelves } = shelvesState();
      if (state.pushShelves && shelves) push({ type: "shelves", shelves: summaries(shelves, state.units) }, "shelves");
    }),
    // The app only knows the services that sign people in.
    ...syncedSources().filter(({ id }) => isProvider(id)).map(({ id, sync }) =>
      sync.subscribe(() => {
        const now = sync.getState();
        if (id === "hardcover") {
          // A finished import can bring new piles (the first one makes "All read").
          if (state.syncing && !now.running && now.status?.run?.phase === "done") void reloadShelves();
          state.syncing = now.running;
        }
        push(syncPush(id, now), `sync:${id}`);
      }),
    ),
  );
  // Back in the foreground: send what is queued, then take what changed on other devices.
  const onVisible = () => {
    if (document.visibilityState !== "visible" || !bridge) return;
    for (const id of bridge.open.keys()) void shelfStore(id).refresh();
  };
  document.addEventListener("visibilitychange", onVisible);
  state.teardown.push(() => document.removeEventListener("visibilitychange", onVisible));

  window.swipesortBridge = {
    async call(name, args) {
      const fn = Object.hasOwn(calls, name) ? calls[name] : null;
      if (!fn) throw new BridgeError("unknown_call", `No bridge call named ${String(name)}.`);
      try {
        return await fn(args && typeof args === "object" ? args : {});
      } catch (e) {
        throw bridgeError(e);
      }
    },
  };
  void postNative({ type: "ready", version: BRIDGE_VERSION });
  // Bind the store to the signed-in account (as the app shell's useMe does), so the offline queue
  // replays for the right account before the app asks for anything.
  void loadMe();
  return uninstallBridge;
}

export function uninstallBridge() {
  if (!bridge) return;
  closeAll();
  bridge.teardown.forEach((off) => off());
  bridge = null;
  if (typeof window !== "undefined") delete window.swipesortBridge;
}

/** The page at /native/bridge: installs the bridge and renders nothing. */
export function NativeBridge(): null {
  useEffect(() => {
    installBridge();
  }, []);
  return null;
}
