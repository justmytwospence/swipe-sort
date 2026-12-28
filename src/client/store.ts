"use client";
// Optimistic shelf store: local replay + Worker projections, a serialized acknowledged write queue,
// IndexedDB recovery of unsent actions, and explicit conflict handling.

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { replay, undoTarget, type ShelfState } from "@/domain/events";
import { afterAction, answersPrompt, eligibleForRound, promptAllowed, sessionUndoTarget, tierRetiresPrompt, undoRound, validScopedPair } from "@/domain/round";
import type { Action, Entity, EntityKey, Projection, Prompt, Round, RoundRequest, StoredEvent, Tier } from "@/domain/types";
import { place, placementTargets } from "@/engine/placement";
import type { ShelfPayload } from "@/server/shelves";
import { ApiError, get, OfflineError, post } from "./api";
import { compute, type ComputeRequest, type ComputeResult } from "./compute";
import { loadPending, savePending, type Pending } from "./pending";

export type SaveStatus = "loading" | "saved" | "saving" | "offline" | "conflict" | "error";

export type ShelfSnapshot = {
  payload: ShelfPayload | null;
  events: StoredEvent[];
  state: ShelfState;
  round: Round | null;
  projection: Projection | null;
  /** True while the next comparison is being chosen locally. */
  thinking: boolean;
  status: SaveStatus;
  message: string | null;
  staleCount: number;
  /** The comparisons behind `staleCount`, and whether each can still be saved as it is. */
  aside: { a: EntityKey; b: EntityKey; r: "a" | "b" | "tie"; within: Tier | null; ready: boolean }[];
  entities: Map<EntityKey, Entity>;
  active: EntityKey[];
  canUndo: boolean;
  /** Undo inside the current session within a tier, which stops where the session began. */
  canUndoSession: boolean;
  loadError: string | null;
};

// Queued work is bound to the signed-in account's stable id. Nothing is loaded, queued or persisted
// before that identity is known, and switching accounts drops every cached pile store.
let accountId: string | null = null;
let identityLoader: (() => Promise<unknown>) | null = null;

export function setStoreAccount(id: string) {
  if (accountId && accountId !== id) stores.clear();
  accountId = id;
}

/** Forget the bound account and every cached pile store (sign-out). */
export function resetStoreAccount() {
  accountId = null;
  stores.clear();
}

/** Registered by the account loader so a pile opened first can wait for the signed-in identity. */
export function setIdentityLoader(fn: () => Promise<unknown>) {
  identityLoader = fn;
}

async function storeAccount(): Promise<string | null> {
  if (!accountId && identityLoader) await identityLoader().catch(() => undefined);
  return accountId;
}

type QueueItem = Pending & { awaitingPrompt?: boolean };

class ShelfStore {
  private listeners = new Set<() => void>();
  private snap: ShelfSnapshot;
  private payload: ShelfPayload | null = null;
  private events: StoredEvent[] = [];
  private state: ShelfState = replay([]);
  private round: Round | null = null;
  private projection: Projection | null = null;
  private queue: QueueItem[] = [];
  private sending = false;
  private status: SaveStatus = "loading";
  private message: string | null = null;
  /** Comparisons a conflict turned away, kept until you save or discard them. */
  private aside: Pending[] = [];
  private thinking = false;
  private loadError: string | null = null;
  private worker: Worker | null = null;
  private computeId = 0;
  private appliedCompute = 0;
  private promptFor = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private localSeq = 1_000_000_000;
  /** The account whose queue this store reads and writes; set once identity is ready. */
  private owner: string | null = null;

  constructor(public id: string) {
    this.snap = this.build();
    if (typeof window !== "undefined") {
      window.addEventListener("online", () => this.flush());
      try {
        this.worker = new Worker(new URL("./engine.worker.ts", import.meta.url), { type: "module" });
        this.worker.onmessage = (e: MessageEvent<ComputeResult>) => this.onCompute(e.data);
      } catch {
        this.worker = null;
      }
    }
    void this.load();
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  snapshot = () => this.snap;

  private build(): ShelfSnapshot {
    const entities = new Map((this.payload?.entities ?? []).map((e) => [e.key, e]));
    const active = (this.payload?.entities ?? []).map((e) => e.key).filter((k) => !this.state.excluded.has(k));
    return {
      payload: this.payload,
      events: this.events,
      state: this.state,
      round: this.round,
      projection: this.projection,
      thinking: this.thinking,
      status: this.status,
      message: this.message,
      staleCount: this.aside.length,
      aside: this.aside.flatMap((p) => (p.action.t === "judge" ? [{ a: p.action.a, b: p.action.b, r: p.action.r, within: p.within ?? null, ready: this.stillPossible(p) }] : [])),
      entities,
      active,
      canUndo: undoTarget(this.events) != null,
      canUndoSession: !!this.round && sessionUndoTarget(this.events, this.round) != null,
      loadError: this.loadError,
    };
  }

  private emit() {
    this.snap = this.build();
    this.listeners.forEach((l) => l());
  }

  async load() {
    try {
      const owner = this.owner ?? (await storeAccount());
      if (!owner) throw typeof navigator !== "undefined" && navigator.onLine === false ? new OfflineError("offline") : new Error("no identity");
      this.owner = owner;
      const payload = await get<ShelfPayload>(`/api/shelves/${this.id}`);
      const stored = await loadPending(owner, this.id);
      const landed = new Set(payload.events.map((e) => e.actionId));
      this.aside = stored.filter((p) => p.aside && !landed.has(p.actionId));
      this.adopt(payload, stored.filter((p) => !p.aside));
      this.loadError = null;
      this.emit();
      this.recompute(this.retireInvalidPair());
      void this.flush();
    } catch (e) {
      this.loadError = e instanceof ApiError && e.status === 404 ? "This pile doesn't exist or isn't yours." : e instanceof OfflineError ? "You're offline. Reconnect to open this pile." : "This pile couldn't be loaded.";
      this.status = "error";
      this.emit();
    }
  }

  /**
   * Take what changed elsewhere when you come back to the page. Queued work goes first, and anything
   * done meanwhile wins: the pile on screen is replaced only when nothing here is waiting. A failure
   * leaves it as it was.
   */
  async refresh(): Promise<void> {
    await this.flush();
    const busy = () => !this.payload || this.queue.length > 0 || this.sending || this.thinking;
    if (busy()) return;
    const { events, round } = this;
    const payload = await get<ShelfPayload>(`/api/shelves/${this.id}`).catch(() => null);
    if (!payload || busy() || this.events !== events || this.round !== round) return;
    if (payload.shelf.revision === this.payload!.shelf.revision && payload.libraryRevision === this.payload!.libraryRevision && JSON.stringify(payload.round) === JSON.stringify(round)) return;
    this.adopt(payload, []);
    this.message = this.asideMessage();
    this.emit();
    this.recompute(this.retireInvalidPair());
  }

  /** Whether a comparison set aside still makes sense: both items in the pile, and in its tier. */
  private stillPossible(p: Pending): boolean {
    if (p.action.t !== "judge") return false;
    const active = new Set(this.activeKeys());
    return [p.action.a, p.action.b].every((k) => active.has(k) && (!p.within || this.state.tiers.get(k) === p.within));
  }

  private asideMessage(): string | null {
    const n = this.aside.length;
    return n ? `${n} comparison${n === 1 ? "" : "s"} from this device couldn't be saved because the pile changed on another device.` : null;
  }

  /** Within a tier, drop a pair that is no longer in it. True when a new one has to be chosen. */
  private retireInvalidPair(): boolean {
    if (!this.round || validScopedPair(this.round, this.activeKeys(), this.state.tiers)) return false;
    this.round = { ...this.round, prompt: null };
    this.thinking = true;
    this.emit();
    return true;
  }

  /** Make the server's state authoritative and re-apply still-pending local actions on top. */
  private adopt(payload: ShelfPayload, pending: Pending[]) {
    this.payload = payload;
    const applied = new Set(payload.events.map((e) => e.actionId));
    const remaining = pending.filter((p) => !applied.has(p.actionId));
    this.events = [...payload.events];
    for (const p of remaining) this.events.push({ seq: ++this.localSeq, actionId: p.actionId, action: marked(p.action, p.within), at: new Date(p.at).toISOString() });
    this.state = replay(this.events);
    this.round = payload.round;
    this.projection = payload.projection;
    this.queue = remaining;
    this.status = this.restStatus();
  }

  private restStatus(): SaveStatus {
    return this.queue.length ? "saving" : this.aside.length ? "conflict" : "saved";
  }

  private activeKeys(): EntityKey[] {
    return (this.payload?.entities ?? []).map((e) => e.key).filter((k) => !this.state.excluded.has(k));
  }

  private recompute(withPrompt: boolean) {
    if (!this.payload) return;
    const id = ++this.computeId;
    if (withPrompt) this.promptFor = id;
    const r = this.round;
    const req: ComputeRequest = {
      id,
      shelfId: this.id,
      revision: id,
      active: this.activeKeys(),
      seeds: Object.entries(this.payload.seeds),
      events: this.events,
      topN: r?.topN ?? this.projection?.topN ?? 10,
      round: withPrompt && r ? { goal: r.goal, focus: r.focus, topN: r.topN, count: r.count, seen: r.seen, skippedSides: r.skippedSides, recent: r.recent, winnerSide: r.winnerSide ?? null, recap: r.recap, compareTier: r.compareTier ?? null } : null,
      warm: this.projection ? Object.values(this.projection.estimates).map((e) => [e.key, e.mean]) : null,
    };
    if (this.worker) this.worker.postMessage(req);
    else setTimeout(() => compute(req, (res) => this.onCompute(res)), 0);
  }

  private onCompute(res: ComputeResult) {
    if (res.id < this.appliedCompute && !(res.phase === "plan" && res.id === this.promptFor)) return;
    if (res.phase === "error") {
      this.message = "Ranking update failed; your choices are still saved.";
      this.emit();
      return;
    }
    if (res.id >= this.appliedCompute) {
      this.projection = res.projection;
      this.appliedCompute = res.id;
    }
    if (res.phase === "plan" && res.id === this.promptFor && this.round) {
      const eligible = eligibleForRound(this.round, this.activeKeys(), this.state.tiers);
      const planned = promptAllowed(this.round, res.prompt, eligible) ? res.prompt : null;
      // An undo while this pair was being chosen has already put the last one back.
      if (this.thinking) this.round = { ...this.round, prompt: planned };
      this.thinking = false;
      const waiting = this.queue.find((q) => q.awaitingPrompt);
      if (waiting) {
        waiting.nextPrompt = planned;
        waiting.awaitingPrompt = false;
        void this.persist();
        void this.flush();
      }
    }
    this.emit();
  }

  /**
   * Apply an action locally, then queue it for the server. Returns false when it can't apply now.
   * `within` is the tier session on screen: Undo there stops where the session began.
   */
  dispatch(input: Action, o: { within?: Tier } = {}): boolean {
    if (!this.payload || !this.round) return false;
    let action = input;
    if (answersPrompt(action) && !this.round.prompt) return false;
    if (action.t === "undo") {
      const ref = o.within ? sessionUndoTarget(this.events, this.round) : undoTarget(this.events);
      if (ref == null) return false;
      const local = { t: "undo" as const, ref };
      this.round = undoRound(this.round, ref);
      this.pushLocal(local, { t: "undo" }, { within: o.within });
      this.retireInvalidPair();
      this.thinking = !this.round.prompt && !this.round.recap && this.round.goal !== "quick";
      this.emit();
      this.recompute(this.thinking);
      return true;
    }
    if (action.t === "place" && this.projection) {
      const active = new Set(this.activeKeys());
      const means = new Map(this.projection.order.map((k) => [k, this.projection!.estimates[k]?.mean ?? 0]));
      const order = place(this.projection.order, action.keys, action.position, active);
      action = { ...action, order, targets: placementTargets(order, action.keys, means) };
    }
    const seq = ++this.localSeq;
    const needsPrompt = answersPrompt(action) || action.t === "exclude" || action.t === "restore" || tierRetiresPrompt(this.round, action);
    const next = afterAction(this.round, seq, action, null);
    // afterAction clears the prompt when it was answered or an on-screen book was excluded.
    const within = answersPrompt(action) ? this.round.compareTier ?? undefined : undefined;
    const wantsPrompt = needsPrompt && !next.recap && next.goal !== "quick" && next.prompt === null;
    this.round = next;
    // Another action while a pair is still being chosen leaves that choice under way.
    this.thinking = wantsPrompt || (this.thinking && next.prompt === null);
    // The server gets our client-side copy of the action without local-only fields it recomputes.
    const wire: Action = action.t === "place" ? { t: "place", keys: action.keys, position: action.position } : action;
    this.pushLocal(marked(action, within), wire, { awaitingPrompt: wantsPrompt, within, seq });
    this.recompute(wantsPrompt);
    return true;
  }

  /** `seq` is the one the round recorded for this action, so an undo finds it there. */
  private pushLocal(local: Action, wire: Action, o: { awaitingPrompt?: boolean; within?: Tier; seq?: number } = {}) {
    const actionId = crypto.randomUUID();
    this.events = [...this.events, { seq: o.seq ?? ++this.localSeq, actionId, action: local, at: new Date().toISOString() }];
    this.state = replay(this.events);
    this.queue.push({ actionId, action: wire, nextPrompt: null, at: Date.now(), awaitingPrompt: o.awaitingPrompt ?? false, ...(o.within ? { within: o.within } : {}) });
    this.status = "saving";
    this.emit();
    void this.persist();
    void this.flush();
  }

  private persist() {
    if (!this.owner) return Promise.resolve();
    const plain = ({ awaitingPrompt: _, ...p }: QueueItem): Pending => p; // eslint-disable-line @typescript-eslint/no-unused-vars
    return savePending(this.owner, this.id, [...this.aside, ...this.queue].map(plain));
  }

  async flush(): Promise<void> {
    if (this.sending || !this.payload || !this.owner) return;
    this.sending = true;
    try {
      while (this.queue.length) {
        const item = this.queue[0];
        if (item.awaitingPrompt) break;
        try {
          const delta: { revision: number; event: StoredEvent; round: Round; duplicate?: boolean } = await post<{ revision: number; event: StoredEvent; round: Round; duplicate?: boolean }>(`/api/shelves/${this.id}/actions`, {
            actionId: item.actionId,
            revision: this.payload.shelf.revision,
            action: item.action,
            nextPrompt: item.nextPrompt,
            ...(item.within ? { within: item.within } : {}),
            ...(item.reviewed ? { reviewed: true } : {}),
          });
          this.payload = { ...this.payload, shelf: { ...this.payload.shelf, revision: delta.revision } };
          this.events = this.events.map((e) => (e.actionId === item.actionId ? delta.event : e));
          this.state = replay(this.events);
          this.queue.shift();
          if (!this.queue.length && !this.thinking) this.round = mergeRound(this.round, delta.round);
          // A landed write must not hide an unacknowledged conflict banner (it shows while staleCount > 0).
          this.status = this.restStatus();
          if (!this.aside.length) this.message = null;
          await this.persist();
          this.emit();
        } catch (e) {
          if (e instanceof OfflineError) {
            this.status = "offline";
            this.emit();
            this.retryLater(4000);
            return;
          }
          if (e instanceof ApiError && e.status === 429) {
            this.retryLater(((e.body.retryAfter as number) ?? 5) * 1000);
            return;
          }
          if (e instanceof ApiError && (e.status === 409 || e.status === 422)) {
            await this.resync();
            continue;
          }
          this.status = "error";
          this.message = e instanceof Error ? e.message : "Couldn't save";
          this.emit();
          this.retryLater(8000);
          return;
        }
      }
    } finally {
      this.sending = false;
    }
  }

  private retryLater(ms: number) {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.flush();
    }, ms);
  }

  /**
   * After a conflict: take the server's state and keep the pending edits that still apply. Comparisons
   * are set aside for you to save or discard (`keepAside`, `dismissConflict`); skips are just dropped.
   */
  private async resync() {
    const payload = await get<ShelfPayload>(`/api/shelves/${this.id}`);
    const applied = new Set(payload.events.map((e) => e.actionId));
    const remaining = this.queue.filter((q) => !applied.has(q.actionId));
    const stale = remaining.filter((q) => q.action.t === "judge");
    const keep = remaining.filter((q) => !answersPrompt(q.action) && q.action.t !== "undo");
    this.aside = [...this.aside, ...stale.map(({ actionId, action, at, within }): Pending => ({ actionId, action, nextPrompt: null, at, aside: true, ...(within ? { within } : {}) }))];
    this.adopt(payload, keep);
    if (this.aside.length) this.status = "conflict";
    this.message = this.asideMessage();
    this.thinking = false;
    await this.persist();
    this.emit();
    this.recompute(this.retireInvalidPair());
  }

  /** Discard the comparisons a conflict set aside. */
  dismissConflict() {
    this.settleAside([]);
  }

  /** Save the comparisons a conflict set aside, those whose two items can still be compared. */
  keepAside() {
    this.settleAside(this.aside.filter((p) => this.stillPossible(p)));
  }

  private settleAside(keep: Pending[]) {
    this.aside = [];
    this.message = null;
    for (const { actionId, action, at, within } of keep) {
      this.events = [...this.events, { seq: ++this.localSeq, actionId, action: marked(action, within), at: new Date(at).toISOString() }];
      this.queue.push({ actionId, action, nextPrompt: null, at, reviewed: true, ...(within ? { within } : {}) });
    }
    this.state = replay(this.events);
    this.status = this.restStatus();
    this.emit();
    void this.persist();
    if (keep.length) this.recompute(false);
    void this.flush();
  }

  async idle(): Promise<void> {
    for (let i = 0; i < 100 && (this.queue.length || this.sending); i++) {
      await this.flush();
      if (!this.queue.length) break;
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  async startRound(req: RoundRequest): Promise<void> {
    await this.idle();
    const { round } = await post<{ round: Round }>(`/api/shelves/${this.id}/round`, req);
    this.round = round;
    this.thinking = false;
    this.emit();
  }

  /** Quick tier: move past the current book without declaring a tier. */
  async quickSkip(): Promise<void> {
    if (!this.round || this.round.goal !== "quick") return;
    const quickIndex = this.round.quickIndex + 1;
    this.round = { ...this.round, quickIndex };
    this.emit();
    await this.idle();
    try {
      const { round } = await post<{ round: Round }>(`/api/shelves/${this.id}/round`, { goal: "quick", quickIndex });
      if (round.quickIndex === quickIndex) this.round = round;
    } catch {
      /* local cursor still advanced */
    }
    this.emit();
  }

  async reload() {
    await this.idle();
    await this.load();
  }
}

/** What the server will store for a comparison made within a tier: it leaves a hand-made order alone. */
const marked = (action: Action, within?: Tier): Action => (action.t === "judge" && within ? { ...action, scoped: true } : action);

/** Prefer the server's round, but keep our prompt when it is the same pair. */
function mergeRound(local: Round | null, server: Round): Round {
  if (!local) return server;
  if (local.prompt && server.prompt && local.prompt.a === server.prompt.a && local.prompt.b === server.prompt.b) return server;
  return server;
}

const stores = new Map<string, ShelfStore>();

export function shelfStore(id: string): ShelfStore {
  let s = stores.get(id);
  if (!s) stores.set(id, (s = new ShelfStore(id)));
  return s;
}

export function dropStore(id: string) {
  stores.delete(id);
}

export function useShelf(id: string) {
  const store = useMemo(() => shelfStore(id), [id]);
  const snap = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && void store.refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [store]);
  return { ...snap, store };
}

export type { Prompt };
