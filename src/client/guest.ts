"use client";
// Ranking someone's template without an account. Everything happens in this browser with the same engine
// and round logic as a pile's store (`store.ts`), and is kept in localStorage per template version until
// it is saved or started over. Nothing is sent anywhere before that.

import { z } from "zod";
import { replay, undoTarget, type ShelfState } from "@/domain/events";
import { ClaimRequest, GUEST_MAX_ACTIONS, GuestAction, guestActionsValid, PileTemplate } from "@/domain/pile-template";
import { afterAction, answersPrompt, eligibleForRound, newRound, promptAllowed, undoRound } from "@/domain/round";
import { defaultConfig, type Action, type Entity, type EntityKey, type Projection, type Round, type StoredEvent } from "@/domain/types";
import { project } from "@/engine/project";
import type { ShelfPayload } from "@/server/shelves";
import { uuid } from "@/ui/uuid";
import { ApiError, post } from "./api";
import { compute, type ComputeRequest, type ComputeResult } from "./compute";
import type { ShelfSnapshot } from "./store";

const PREFIX = "swipesort:guest:";
/** Which ranking to save after signing in elsewhere: the sign-in itself never learns it. */
const SAVING = "swipesort:guest-saving";
const TOP_N = 10;

const Progress = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  version: z.number().int().min(1),
  template: PileTemplate,
  /** Random per ranking, so two people are asked different pairs. */
  seed: z.string().uuid(),
  claimId: ClaimRequest.shape.claimId,
  actions: z.array(GuestAction).max(GUEST_MAX_ACTIONS),
  round: z.custom<Round>((r) => !!r && typeof r === "object" && (["stack", "seen", "skippedSides", "recent"] as const).every((k) => Array.isArray((r as Round)[k]))),
});
export type GuestProgress = z.infer<typeof Progress>;

const freshRound = () => newRound({ goal: "continue", focus: null, topN: TOP_N, startOrder: [] });
export const startProgress = (token: string, version: number, template: PileTemplate): GuestProgress => ({ token, version, template, seed: uuid(), claimId: uuid(), actions: [], round: freshRound() });

const keyOf = (p: Pick<GuestProgress, "token" | "version">) => `${PREFIX}${p.token}:${p.version}`;

/** localStorage, or nothing where the browser refuses it. */
function storage<T>(fn: (s: Storage) => T): T | null {
  try {
    return fn(window.localStorage);
  } catch {
    return null;
  }
}

function read(key: string): GuestProgress | null {
  const raw = storage((s) => s.getItem(key));
  if (!raw) return null;
  try {
    const p = Progress.parse(JSON.parse(raw));
    return guestActionsValid(p.actions, new Set(p.template.entries.map((e) => e.id))) ? p : null;
  } catch {
    return null;
  }
}

const keysFor = (token: string) => storage((s) => Object.keys(s).filter((k) => k.startsWith(`${PREFIX}${token}:`))) ?? [];

/** A ranking of this template under way in this browser: of this version, else of an earlier one. Opening one and leaving is not yet a ranking. */
export function keptProgress(token: string, version: number): GuestProgress | null {
  const found = keysFor(token).flatMap((k) => read(k) ?? []).filter((p) => p.actions.length > 0);
  return found.find((p) => p.version === version) ?? found.sort((a, b) => b.version - a.version)[0] ?? null;
}

export const forgetProgress = (token: string) => void storage((s) => keysFor(token).forEach((k) => s.removeItem(k)));

/** Remember which ranking a sign-in on another site is for. False when it couldn't be kept. */
export const markSaving = (p: GuestProgress) => !!storage((s) => (s.setItem(SAVING, keyOf(p)), true));
export function progressToSave(): GuestProgress | null {
  const key = storage((s) => s.getItem(SAVING));
  return key?.startsWith(PREFIX) ? read(key) : null;
}

const toEvents = (actions: GuestAction[]): StoredEvent[] => actions.map((action, i) => ({ seq: i + 1, actionId: String(i + 1), action, at: "" }));

export const choicesIn = (p: GuestProgress) => replay(toEvents(p.actions)).judgments.length;

export class GuestStore {
  private listeners = new Set<() => void>();
  private events: StoredEvent[];
  private state: ShelfState;
  private round: Round;
  private projection: Projection;
  private thinking = false;
  /** False when this browser won't keep the ranking: closing the page loses it. */
  private stored = true;
  private saved = false;
  private worker: Worker | null = null;
  private computeId = 0;
  private readonly entities: Map<EntityKey, Entity>;
  private snap: ShelfSnapshot;

  constructor(private progress: GuestProgress) {
    const { token, template } = progress;
    this.entities = new Map(
      template.entries.map((e, i) => [e.id, { key: e.id, kind: "item", name: e.name, authors: e.subtitle ? [e.subtitle] : [], bookIds: [i + 1], covers: [e.art ? { url: artUrl(token, e.art), color: null, width: null, height: null } : null] }]),
    );
    this.events = toEvents(progress.actions);
    this.state = replay(this.events);
    this.round = progress.round.prompt && !promptAllowed(progress.round, progress.round.prompt, this.eligible()) ? freshRound() : progress.round;
    this.projection = project({ active: this.active(), seeds: new Map(), state: this.state, topN: TOP_N, revision: this.events.length, draws: 0 }).projection;
    this.snap = this.build();
  }

  get token() {
    return this.progress.token;
  }
  get current(): GuestProgress {
    return this.progress;
  }
  /** No more choices fit in one ranking here; a saved pile has no limit. */
  get full() {
    return this.events.length >= GUEST_MAX_ACTIONS;
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  snapshot = () => this.snap;

  /** Run while the page shows it. Returns how to stop. */
  open(): () => void {
    try {
      this.worker = new Worker(new URL("./engine.worker.ts", import.meta.url), { type: "module" });
      this.worker.onmessage = (e: MessageEvent<ComputeResult>) => this.onCompute(e.data);
    } catch {
      this.worker = null;
    }
    // Another tab went on with the same ranking: take it from there.
    const onStorage = (e: StorageEvent) => {
      const p = e.key === keyOf(this.progress) && e.newValue ? read(e.key) : null;
      if (!p) return;
      this.progress = p;
      this.events = toEvents(p.actions);
      this.state = replay(this.events);
      this.round = p.round;
      this.choose(!p.round.prompt);
    };
    window.addEventListener("storage", onStorage);
    this.persist();
    this.choose(!this.round.prompt);
    return () => {
      window.removeEventListener("storage", onStorage);
      this.worker?.terminate();
      this.worker = null;
    };
  }

  private active = (): EntityKey[] => [...this.entities.keys()].filter((k) => !this.state.excluded.has(k));
  private eligible = () => eligibleForRound({}, this.active(), this.state.tiers);

  private build(): ShelfSnapshot {
    const { template, token } = this.progress;
    const undo = undoTarget(this.events) != null;
    const payload: ShelfPayload = {
      shelf: { id: token, name: template.title, question: template.question, config: defaultConfig({ unit: template.unit }), revision: this.events.length, lastActiveAt: "" },
      unit: template.unit,
      entities: [...this.entities.values()],
      suspended: [],
      unavailable: [],
      collisions: [],
      seeds: {},
      events: this.events,
      round: this.round,
      projection: this.projection,
      libraryRevision: 0,
      lists: [],
      share: null,
    };
    return {
      payload,
      events: this.events,
      state: this.state,
      round: this.round,
      projection: this.projection,
      thinking: this.thinking,
      status: this.stored ? "saved" : "error",
      message: null,
      staleCount: 0,
      aside: [],
      entities: this.entities,
      active: this.active(),
      canUndo: undo,
      canUndoSession: undo,
      loadError: null,
    };
  }

  private emit() {
    this.snap = this.build();
    this.listeners.forEach((l) => l());
  }

  private persist() {
    if (this.saved) return;
    this.progress = { ...this.progress, actions: this.events.map((e) => e.action as GuestAction), round: this.round };
    this.stored = !!storage((s) => (s.setItem(keyOf(this.progress), JSON.stringify(this.progress)), true));
  }

  /** Refit, and pick the next pair when one is wanted. */
  private choose(withPrompt: boolean) {
    this.thinking = withPrompt;
    this.emit();
    const r = this.round;
    const req: ComputeRequest = {
      id: ++this.computeId,
      shelfId: this.progress.seed,
      revision: this.events.length,
      active: this.active(),
      seeds: [],
      events: this.events,
      topN: TOP_N,
      round: withPrompt ? r : null,
      warm: Object.values(this.projection.estimates).map((e) => [e.key, e.mean]),
    };
    if (this.worker) this.worker.postMessage(req);
    else setTimeout(() => compute(req, (res) => this.onCompute(res)), 0);
  }

  private onCompute(res: ComputeResult) {
    // Every request starts from the state on screen, so only the newest one counts.
    if (res.id !== this.computeId) return;
    if (res.phase === "error") {
      this.thinking = false;
      this.emit();
      return;
    }
    this.projection = res.projection;
    if (res.phase === "plan" && this.thinking) {
      this.round = { ...this.round, prompt: promptAllowed(this.round, res.prompt, this.eligible()) ? res.prompt : null };
      this.thinking = false;
      this.persist();
    }
    this.emit();
  }

  dispatch(action: Action): boolean {
    if (this.saved || this.full || (answersPrompt(action) && !this.round.prompt)) return false;
    let made = action;
    const seq = this.events.length + 1;
    if (action.t === "undo") {
      const ref = undoTarget(this.events);
      if (ref == null) return false;
      made = { t: "undo", ref };
      this.round = undoRound(this.round, ref);
    } else this.round = afterAction(this.round, seq, action, null);
    this.events = [...this.events, { seq, actionId: String(seq), action: made, at: "" }];
    this.state = replay(this.events);
    // Undoing a restore from before this session takes the item out again, maybe out of this pair.
    const { prompt } = this.round;
    if (prompt && [prompt.a, prompt.b].some((k) => this.state.excluded.has(k))) this.round = { ...this.round, prompt: null };
    this.persist();
    this.choose(!this.round.prompt);
    return true;
  }

  /** Go on ranking: the pair on screen, or a new session once this one has run out of pairs. */
  resume() {
    if (this.round.prompt || this.thinking) return;
    this.round = freshRound();
    this.persist();
    this.choose(true);
  }

  /**
   * Save as a pile of the signed-in account; its id. The ranking is forgotten here only once it is
   * there. `another` is your answer to `already_saved`: keep that pile and make this one too.
   */
  async save(another = false): Promise<string> {
    const { token, version, claimId } = this.progress;
    try {
      const { id } = await post<{ id: string }>(`/api/template/${token}/claim`, { claimId, version, actions: this.events.map((e) => e.action), ...(another ? { another } : {}) });
      this.saved = true;
      forgetProgress(token);
      storage((s) => s.removeItem(SAVING));
      return id;
    } catch (e) {
      // This claim may be the one that made that pile: another pile needs a claim of its own.
      if (e instanceof ApiError && e.code === "already_saved") {
        this.progress = { ...this.progress, claimId: uuid() };
        this.persist();
      }
      throw e;
    }
  }
}

export const artUrl = (token: string, imageId: string) => `/api/template/${token}/artwork/${imageId}`;
