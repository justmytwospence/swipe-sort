// Replays a shelf's append-only evidence log into its current state. Undo is a compensating event
// that removes the effect of an earlier one; nothing is ever rewritten.

import type { Action, EntityKey, StoredEvent, Tier } from "./types";

export type Judgment = { seq: number; a: EntityKey; b: EntityKey; r: "a" | "b" | "tie" };

export type ShelfState = {
  excluded: Set<EntityKey>;
  tiers: Map<EntityKey, Tier>;
  /** Global presentation order of tiered competitors; a row is this order filtered by tier. */
  tierOrder: EntityKey[];
  judgments: Judgment[];
  /** Latest soft placement target per competitor. */
  targets: Map<EntityKey, number>;
  /** Display order from the latest placement, until new judgment evidence arrives (within a tier doesn't count). */
  manualOrder: EntityKey[] | null;
  /** Effective undoable event seqs, oldest first. */
  undoable: number[];
  /** Seqs removed by undo. */
  undone: Set<number>;
  lastSeq: number;
};

const UNDOABLE = new Set<Action["t"]>(["judge", "skip", "skipSide", "exclude", "restore", "tier", "place"]);

export function emptyState(): ShelfState {
  return { excluded: new Set(), tiers: new Map(), tierOrder: [], judgments: [], targets: new Map(), manualOrder: null, undoable: [], undone: new Set(), lastSeq: 0 };
}

/** Which earlier event an undo appended now would cancel. */
export function undoTarget(events: StoredEvent[]): number | null {
  const stack: number[] = [];
  for (const e of events) {
    if (e.action.t === "undo") {
      const ref = e.action.ref;
      const i = ref == null ? stack.length - 1 : stack.lastIndexOf(ref);
      if (i >= 0) stack.splice(i, 1);
    } else if (UNDOABLE.has(e.action.t)) stack.push(e.seq);
  }
  return stack.length ? stack[stack.length - 1] : null;
}

export function replay(events: StoredEvent[]): ShelfState {
  const sorted = [...events].sort((x, y) => x.seq - y.seq);
  const undone = new Set<number>();
  const stack: number[] = [];
  for (const e of sorted) {
    if (e.action.t === "undo") {
      const ref = e.action.ref;
      const i = ref == null ? stack.length - 1 : stack.lastIndexOf(ref);
      if (i >= 0) undone.add(stack.splice(i, 1)[0]);
    } else if (UNDOABLE.has(e.action.t)) stack.push(e.seq);
  }
  const s = emptyState();
  s.undone = undone;
  s.undoable = stack;
  for (const e of sorted) {
    s.lastSeq = Math.max(s.lastSeq, e.seq);
    if (undone.has(e.seq)) continue;
    applyAction(s, e.seq, e.action);
  }
  return s;
}

export function applyAction(s: ShelfState, seq: number, a: Action): void {
  switch (a.t) {
    case "judge":
      s.judgments.push({ seq, a: a.a, b: a.b, r: a.r });
      if (!a.scoped) s.manualOrder = null;
      break;
    case "exclude":
      a.keys.forEach((k) => s.excluded.add(k));
      break;
    case "restore":
      a.keys.forEach((k) => s.excluded.delete(k));
      break;
    case "tier": {
      const keys = [...new Set(a.keys)];
      const moving = new Set(keys);
      s.tierOrder = s.tierOrder.filter((k) => !moving.has(k));
      for (const k of keys) {
        if (a.tier) s.tiers.set(k, a.tier);
        else s.tiers.delete(k);
      }
      if (a.tier) {
        const before = a.before && !moving.has(a.before) && s.tiers.get(a.before) === a.tier ? s.tierOrder.indexOf(a.before) : -1;
        if (before >= 0) s.tierOrder.splice(before, 0, ...keys);
        else s.tierOrder.push(...keys);
      }
      break;
    }
    case "place":
      for (const [k, v] of Object.entries(a.targets ?? {})) s.targets.set(k, v);
      if (a.order) s.manualOrder = a.order.slice();
      break;
    default:
      break;
  }
}

/** Unordered pair id. */
export const pairId = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
