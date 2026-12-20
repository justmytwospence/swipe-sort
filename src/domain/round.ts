// Session ("round") transitions shared by server and client. A round is ten prompts toward one goal.

import { pairId } from "./events";
import type { Action, EntityKey, Goal, Prompt, Round, RoundSnapshot, Tier } from "./types";
import { ROUND_LENGTH } from "./types";

const STACK_LIMIT = 100;

export function newRound(args: { goal: Goal; focus: EntityKey | null; topN: number; startOrder: EntityKey[]; quick?: EntityKey[]; compareTier?: Tier | null }): Round {
  return {
    goal: args.goal,
    compareTier: args.goal === "continue" ? args.compareTier ?? null : null,
    focus: args.focus,
    topN: args.topN,
    prompt: null,
    count: 0,
    choices: 0,
    skips: 0,
    seen: [],
    skippedSides: [],
    recent: [],
    winnerSide: null,
    startOrder: args.startOrder,
    recap: null,
    quick: args.quick ?? [],
    quickIndex: 0,
    stack: [],
  };
}

export function snapshot(r: Round): RoundSnapshot {
  return { prompt: r.prompt, count: r.count, choices: r.choices, skips: r.skips, seen: r.seen, skippedSides: r.skippedSides, recent: r.recent, winnerSide: r.winnerSide ?? null, quickIndex: r.quickIndex };
}

/**
 * The items this round may ask about: the active ones, and in a round within a tier only those you
 * put in that tier (by hand, never a suggestion).
 */
export function eligibleForRound(r: Pick<Round, "compareTier">, active: Iterable<EntityKey>, tiers: ReadonlyMap<EntityKey, Tier>): Set<EntityKey> {
  const out = new Set<EntityKey>();
  for (const k of active) if (!r.compareTier || tiers.get(k) === r.compareTier) out.add(k);
  return out;
}

/** Whether `p` may be asked now: distinct, eligible (`eligibleForRound`), not skipped, not already asked this round. */
export function promptAllowed(r: Round, p: Prompt | null | undefined, active: Set<EntityKey>): p is Prompt {
  if (!p || p.a === p.b) return false;
  if (!active.has(p.a) || !active.has(p.b)) return false;
  if (r.skippedSides.includes(p.a) || r.skippedSides.includes(p.b)) return false;
  if (r.seen.includes(pairId(p.a, p.b))) return false;
  if (r.goal === "focus" && r.focus && p.a !== r.focus && p.b !== r.focus) return false;
  return true;
}

/** Whether the action consumes the current prompt (and must match it exactly). */
export const answersPrompt = (a: Action) => a.t === "judge" || a.t === "skip" || a.t === "skipSide";

export function matchesPrompt(r: Round, a: Action): boolean {
  if (!r.prompt) return false;
  if (a.t === "judge" || a.t === "skip") return a.a === r.prompt.a && a.b === r.prompt.b;
  if (a.t === "skipSide") return (a.key === r.prompt.a && a.other === r.prompt.b) || (a.key === r.prompt.b && a.other === r.prompt.a);
  return true;
}

/**
 * Round after `action` (appended as `seq`). `nextPrompt` must already be validated by the caller,
 * and `moved` is how many competitors changed rank since the round started (for the recap).
 */
export function afterAction(r0: Round, seq: number, action: Action, nextPrompt: Prompt | null, moved: () => number): Round {
  // The winner is only remembered for the very next prompt: every other action clears it.
  const r: Round = { ...r0, winnerSide: null, stack: [...r0.stack, { seq, snap: snapshot(r0) }].slice(-STACK_LIMIT) };
  switch (action.t) {
    case "judge":
    case "skip":
    case "skipSide": {
      const a = action.t === "skipSide" ? action.key : action.a;
      const b = action.t === "skipSide" ? action.other : action.b;
      r.count = r0.count + 1;
      if (action.t === "judge") r.choices = r0.choices + 1;
      else r.skips = r0.skips + 1;
      r.seen = [...r0.seen, pairId(a, b)];
      if (action.t === "skipSide") r.skippedSides = [...r0.skippedSides, action.key];
      r.recent = [a, b];
      if (action.t === "judge" && r0.goal === "continue" && (action.r === "a" || action.r === "b")) r.winnerSide = action.r;
      if (r.count >= ROUND_LENGTH) {
        r.prompt = null;
        r.recap = { choices: r.choices, skips: r.skips, moved: moved() };
      } else r.prompt = nextPrompt;
      break;
    }
    case "exclude":
      if (r0.prompt && (action.keys.includes(r0.prompt.a) || action.keys.includes(r0.prompt.b))) r.prompt = nextPrompt;
      break;
    case "restore":
      if (!r0.prompt && !r0.recap && r0.goal !== "quick") r.prompt = nextPrompt;
      break;
    case "tier":
      if (r0.goal === "quick" && action.keys.length === 1 && action.keys[0] === r0.quick[r0.quickIndex]) r.quickIndex = r0.quickIndex + 1;
      // Within a tier, moving one of the pair out of it retires the question without counting it.
      if (tierRetiresPrompt(r0, action)) r.prompt = nextPrompt;
      break;
    default:
      break;
  }
  return r;
}

/** Whether a tier change takes one of the current pair out of the round's tier. */
export function tierRetiresPrompt(r: Round, action: Action): boolean {
  if (action.t !== "tier" || !r.compareTier || !r.prompt || action.tier === r.compareTier) return false;
  return action.keys.includes(r.prompt.a) || action.keys.includes(r.prompt.b);
}

/** Restore the round to before `seq` when that action is the latest one recorded in this round. */
export function undoRound(r: Round, seq: number): Round {
  const top = r.stack[r.stack.length - 1];
  if (!top || top.seq !== seq) return r;
  return { ...r, ...top.snap, winnerSide: top.snap.winnerSide ?? null, recap: null, stack: r.stack.slice(0, -1) };
}

export function movedCount(start: EntityKey[], end: EntityKey[]): number {
  const endPos = new Map(end.map((k, i) => [k, i]));
  const common = start.filter((k) => endPos.has(k));
  const startPos = new Map(common.map((k, i) => [k, i]));
  const endCommon = end.filter((k) => startPos.has(k));
  let moved = 0;
  endCommon.forEach((k, i) => (startPos.get(k) !== i ? moved++ : null));
  return moved;
}
