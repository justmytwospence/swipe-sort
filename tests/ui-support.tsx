// Shared fixtures for the browser-side tests: DOM polyfills, a one-shelf payload, an in-memory fake
// server behind `fetch`, and a hand-built ShelfSnapshot for rendering components directly.

import { act } from "@testing-library/react";
import { pairId, replay, undoTarget } from "@/domain/events";
import { afterAction, answersPrompt, eligibleForRound, matchesPrompt, newRound, promptAllowed, sessionUndoTarget, tierRetiresPrompt, undoRound } from "@/domain/round";
import { defaultConfig, type Action, type Entity, type EntityKey, type Prompt, type Round, type RoundRequest, type StoredEvent, type Tier, type Unit } from "@/domain/types";
import { mediaCopy, type MediaItem, type MediaUnit } from "@/domain/media";
import { project } from "@/engine/project";
import type { ShelfSnapshot } from "@/client/store";
import type { ShelfPayload } from "@/server/shelves";

// ---------------------------------------------------------------- DOM polyfills

/** A simulated window and pointer for `matchMedia`: a desktop (1280x800, mouse) until a test says otherwise. */
export type Viewport = { width: number; height: number; coarse: boolean; hover: boolean };
const DESKTOP: Viewport = { width: 1280, height: 800, coarse: false, hover: true };
const viewport: Viewport = { ...DESKTOP };
const watchers = new Set<{ mq: { matches: boolean; media: string }; listeners: Set<(e: { matches: boolean }) => void> }>();

function evaluate(query: string): boolean {
  return query.split(",").some((alt) =>
    alt.split(/\s+and\s+/).every((part) => {
      const m = /^\(\s*([a-z-]+)\s*(?::\s*([a-z]+|[0-9.]+)(?:px)?)?\s*\)$/.exec(part.trim());
      if (!m) return false;
      const [, feature, value] = m;
      const n = Number(value);
      switch (feature) {
        case "min-width": return viewport.width >= n;
        case "max-width": return viewport.width <= n;
        case "min-height": return viewport.height >= n;
        case "max-height": return viewport.height <= n;
        case "pointer": return value === (viewport.coarse ? "coarse" : "fine");
        case "hover": return value === (viewport.hover ? "hover" : "none");
        default: return false;
      }
    }),
  );
}

/** Changes the simulated window or pointer and tells every `matchMedia` listener that flipped. */
export function setViewport(next: Partial<Viewport>) {
  Object.assign(viewport, next);
  act(() => {
    for (const w of watchers) {
      const matches = evaluate(w.mq.media);
      if (matches !== w.mq.matches) {
        w.mq.matches = matches;
        for (const l of [...w.listeners]) l({ matches });
      }
    }
  });
}
export const resetViewport = () => setViewport(DESKTOP);
/** Phone portrait, a finger. */
export const PHONE: Partial<Viewport> = { width: 390, height: 844, coarse: true, hover: false };

export function installDomPolyfills() {
  if (!window.matchMedia) {
    window.matchMedia = ((query: string) => {
      const listeners = new Set<(e: { matches: boolean }) => void>();
      const mq = {
        matches: evaluate(query),
        media: query,
        onchange: null,
        addEventListener: (_: string, l: (e: { matches: boolean }) => void) => listeners.add(l),
        removeEventListener: (_: string, l: (e: { matches: boolean }) => void) => listeners.delete(l),
        addListener: (l: (e: { matches: boolean }) => void) => listeners.add(l),
        removeListener: (l: (e: { matches: boolean }) => void) => listeners.delete(l),
        dispatchEvent: () => false,
      };
      watchers.add({ mq, listeners });
      return mq;
    }) as unknown as typeof window.matchMedia;
  }
  if (!("ResizeObserver" in window)) {
    class RO {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;
  }
  if (typeof window.PointerEvent === "undefined") {
    class PointerEventPoly extends MouseEvent {
      pointerId: number;
      pointerType: string;
      constructor(type: string, init: MouseEventInit & { pointerId?: number; pointerType?: string } = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 0;
        this.pointerType = init.pointerType ?? "mouse";
      }
    }
    (window as unknown as { PointerEvent: unknown }).PointerEvent = PointerEventPoly;
    (globalThis as unknown as { PointerEvent: unknown }).PointerEvent = PointerEventPoly;
  }
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
}

// ---------------------------------------------------------------- fixtures

export const KEYS: EntityKey[] = ["b:1", "b:2", "b:3", "b:4", "b:5", "b:6"];
/** The same six competitors as items of a non-book pile (`m:<localId>`). */
export const MEDIA_KEYS: EntityKey[] = KEYS.map((k) => `m:${k.slice(2)}`);
export const keysFor = (unit: Unit = "book") => (unit === "book" ? KEYS : MEDIA_KEYS);

export function makeEntities(unit: Unit = "book"): Entity[] {
  if (unit !== "book") {
    const one = mediaCopy(unit).singular;
    return MEDIA_KEYS.map((key, i) => ({ key, kind: "item", name: `${one.charAt(0).toUpperCase()}${one.slice(1)} ${i + 1}`, authors: [`${2000 + i + 1}`], bookIds: [i + 1], covers: [null] }));
  }
  return KEYS.map((key, i) => ({ key, kind: "book", name: `Book ${i + 1}`, authors: [`Author ${i + 1}`], bookIds: [i + 1], covers: [null] }));
}

/** Library items behind `makeEntities(unit)` for a non-book pile (the payload's `items`). */
export function makeMediaItems(unit: MediaUnit): MediaItem[] {
  return MEDIA_KEYS.map((_, i) => ({
    id: i + 1,
    unit,
    source: unit === "item" ? "import" : "trakt",
    importId: unit === "item" ? "00000000-0000-4000-8000-00000000f11e" : null,
    removed: false,
    title: makeEntities(unit)[i].name,
    subtitle: [`${2000 + i + 1}`],
    image: null,
    releaseYear: unit === "item" ? null : 2000 + i + 1,
    genres: unit === "item" ? [] : ["Drama"],
    rating: unit === "item" ? null : 8,
    ratingMax: 10,
    ratedAt: null,
    plays: unit === "item" ? 0 : 2,
    firstWatched: unit === "item" ? null : "2020-01-02",
    lastWatched: unit === "item" ? null : "2021-03-04",
    watchlisted: false,
    watchlistedAt: null,
    airedRegular: null,
    watchedRegular: null,
    show: null,
    seasonNumber: null,
    episodeNumber: null,
  }));
}

export const FIRST_PROMPT: Prompt = { a: "b:1", b: "b:2" };

export function makeRound(over: Partial<Round> = {}, unit: Unit = "book"): Round {
  const [a, b] = keysFor(unit);
  return { ...newRound({ goal: "continue", focus: null, topN: 3, startOrder: [] }), prompt: unit === "book" ? { ...FIRST_PROMPT } : { a, b }, ...over };
}

const activeFor = (events: StoredEvent[], unit: Unit = "book") => keysFor(unit).filter((k) => !replay(events).excluded.has(k));

export function projectionFor(events: StoredEvent[], revision = 0, unit: Unit = "book") {
  return project({ active: activeFor(events, unit), seeds: new Map(), state: replay(events), topN: 3, revision, draws: 32 }).projection;
}

export function makePayload(o: { events?: StoredEvent[]; revision?: number; round?: Round; unit?: Unit } = {}): ShelfPayload {
  const events = o.events ?? [];
  const revision = o.revision ?? 0;
  const unit = o.unit ?? "book";
  const media = unit !== "book";
  return {
    shelf: {
      id: "shelf",
      name: "Test",
      question: mediaCopy(unit).question,
      config: media ? defaultConfig({ unit, ...(unit === "item" ? { importId: "00000000-0000-4000-8000-00000000f11e" } : {}) }) : defaultConfig(),
      revision,
      lastActiveAt: new Date(0).toISOString(),
    },
    unit,
    ...(media ? { items: makeMediaItems(unit) } : {}),
    entities: makeEntities(unit),
    suspended: [],
    unavailable: [],
    collisions: [],
    seeds: {},
    events,
    round: o.round ?? makeRound({}, unit),
    projection: projectionFor(events, revision, unit),
    libraryRevision: 1,
    lists: [],
    share: null,
  };
}

export function storedEvents(actions: Action[]): StoredEvent[] {
  return actions.map((action, i) => ({ seq: i + 1, actionId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, action, at: new Date(0).toISOString() }));
}

/** A ShelfSnapshot without a store, for rendering components with props. */
export function makeSnapshot(o: { actions?: Action[]; round?: Partial<Round>; thinking?: boolean; status?: ShelfSnapshot["status"]; unit?: Unit } = {}): ShelfSnapshot {
  const unit = o.unit ?? "book";
  const events = storedEvents(o.actions ?? []);
  const state = replay(events);
  const payload = makePayload({ events, round: makeRound(o.round, unit), unit });
  return {
    payload,
    events,
    state,
    round: payload.round,
    projection: payload.projection,
    thinking: o.thinking ?? false,
    status: o.status ?? "saved",
    message: null,
    staleCount: 0,
    aside: [],
    entities: new Map(payload.entities.map((e) => [e.key, e])),
    active: activeFor(events, unit),
    canUndo: undoTarget(events) != null,
    canUndoSession: sessionUndoTarget(events, payload.round) != null,
    loadError: null,
  };
}

// ---------------------------------------------------------------- fake server

type Posted = { actionId: string; revision: number; action: Action; nextPrompt: Prompt | null; within?: Tier; reviewed?: true };

export class FakeServer {
  events: StoredEvent[] = [];
  revision = 0;
  round: Round;
  offline = false;
  /** Every action POST that reached the server (even ones answered with 409). */
  posts: Posted[] = [];
  gets = 0;
  /** Every session start that reached the server. */
  rounds: RoundRequest[] = [];
  /** Serve the next GET as if no event had happened yet (a response lost on the wire). */
  hideEventsOnNextGet = false;
  private nextSeq = 1;
  private byActionId = new Map<string, StoredEvent>();

  /** `unit` serves a pile of that unit (movie, TV or imported items use `m:` keys). */
  constructor(public unit: Unit = "book") {
    this.round = makeRound({}, unit);
  }

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (this.offline) throw new TypeError("Failed to fetch");
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost");
    const method = init?.method ?? "GET";
    const path = url.pathname;
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (path === "/api/library") return json(200, { books: [], next: null, lists: [], revision: 1, lastSyncedAt: null });
    if (/^\/api\/shelves\/[^/]+$/.test(path) && method === "GET") {
      this.gets++;
      if (this.hideEventsOnNextGet) {
        this.hideEventsOnNextGet = false;
        return json(200, makePayload({ events: [], revision: 0, round: makeRound({}, this.unit), unit: this.unit }));
      }
      return json(200, makePayload({ events: this.events, revision: this.revision, round: this.round, unit: this.unit }));
    }
    if (/\/round$/.test(path) && method === "POST") {
      const req = JSON.parse(String(init?.body)) as RoundRequest;
      this.rounds.push(req);
      if (req.goal === "continue") this.startRound(req.compareTier ?? null);
      return json(200, { round: this.round });
    }
    if (/\/actions$/.test(path) && method === "POST") {
      const body = JSON.parse(String(init?.body)) as { actionId: string; revision: number; action: Action; nextPrompt?: Prompt | null; within?: Tier; reviewed?: true };
      this.posts.push({ actionId: body.actionId, revision: body.revision, action: body.action, nextPrompt: body.nextPrompt ?? null, ...(body.within ? { within: body.within } : {}), ...(body.reviewed ? { reviewed: true } : {}) });
      const dup = this.byActionId.get(body.actionId);
      if (dup) return json(200, { revision: this.revision, event: dup, round: this.round, duplicate: true });
      if (body.revision !== this.revision) return json(409, { error: "conflict", message: "This shelf changed on another device.", revision: this.revision });
      const elsewhere = !!body.within && this.round.compareTier !== body.within;
      if (body.reviewed && (elsewhere || !matchesPrompt(this.round, body.action))) {
        const round = this.round;
        const event = this.append(body.actionId, body.action, null);
        this.round = round;
        return json(200, { revision: this.revision, event, round });
      }
      if (elsewhere) return json(409, { error: "stale_scope", message: "Another session has started in this pile.", round: this.round });
      if (answersPrompt(body.action) && !matchesPrompt(this.round, body.action)) return json(409, { error: "stale_prompt", message: "That comparison is no longer the current one.", round: this.round });
      const event = this.append(body.actionId, body.action, body.nextPrompt ?? null);
      return json(200, { revision: this.revision, event, round: this.round });
    }
    return json(404, { error: "not_found" });
  };

  /** A new Continue session, within a tier or not: what this client asked for, or another device. */
  startRound(compareTier: Tier | null) {
    const round = { ...makeRound({}, this.unit), compareTier, startSeq: this.nextSeq, prompt: null };
    this.round = { ...round, prompt: this.anyPrompt(round, this.eligible(round)) };
  }

  private eligible(round: Round) {
    const { tiers } = replay(this.events);
    return eligibleForRound(round, activeFor(this.events, this.unit), tiers);
  }

  /** What another device does: an event lands without this client knowing, bumping the revision. */
  externalAction(action: Action): StoredEvent {
    return this.append(crypto.randomUUID(), action, null);
  }

  /** Seed an event the server already holds (e.g. whose response never reached the client). */
  hold(actionId: string, action: Action, nextPrompt: Prompt | null = null): StoredEvent {
    return this.append(actionId, action, nextPrompt);
  }

  private append(actionId: string, action: Action, nextPrompt: Prompt | null): StoredEvent {
    const seq = this.nextSeq++;
    let stored = action;
    if (action.t === "undo") stored = { t: "undo", ref: undoTarget(this.events) ?? undefined };
    if (action.t === "judge" && this.round.compareTier) stored = { ...action, scoped: true };
    const event: StoredEvent = { seq, actionId, action: stored, at: new Date().toISOString() };
    this.events = [...this.events, event];
    this.byActionId.set(actionId, event);
    this.revision++;
    const activeAfter = this.eligible(this.round);
    if (stored.t === "undo") {
      if (stored.ref != null) this.round = undoRound(this.round, stored.ref);
    } else {
      const needsPrompt = answersPrompt(stored) || stored.t === "exclude" || stored.t === "restore" || tierRetiresPrompt(this.round, stored);
      let candidate: Prompt | null = null;
      if (needsPrompt) {
        const provisional = afterAction(this.round, seq, stored, null);
        if (!provisional.recap && provisional.goal !== "quick" && provisional.prompt === null) {
          candidate = promptAllowed(provisional, nextPrompt, activeAfter) ? nextPrompt : this.anyPrompt(provisional, activeAfter);
        }
      }
      this.round = afterAction(this.round, seq, stored, candidate);
    }
    return event;
  }

  private anyPrompt(round: Round, active: Set<EntityKey>): Prompt | null {
    const keys = [...active];
    for (const a of keys) for (const b of keys) if (a < b && promptAllowed(round, { a, b }, active) && !round.seen.includes(pairId(a, b))) return { a, b };
    return null;
  }
}
