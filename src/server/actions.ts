import "server-only";
import { db, type Queryable } from "./db";
import { HttpError } from "./http";
import { defaultTopN, projection, projectContext, shelfContext, type ShelfContext } from "./shelves";
import { undoTarget } from "@/domain/events";
import { afterAction, answersPrompt, eligibleForRound, matchesPrompt, newRound, promptAllowed, sessionUndoTarget, tierRetiresPrompt, undoRound, validScopedPair } from "@/domain/round";
import type { Action, ActionRequest, EntityKey, Prompt, Round, RoundRequest, StoredEvent } from "@/domain/types";
import { place, placementTargets } from "@/engine/placement";
import { next, scheduleSeed } from "@/engine/schedule";

async function saveRound(q: Queryable, owner: string, shelfId: string, round: Round) {
  await q.query(
    "INSERT INTO rounds(account_id, shelf_id, data, updated_at) VALUES ($1, $2, $3, now()) ON CONFLICT (shelf_id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()",
    [owner, shelfId, JSON.stringify(round)],
  );
}

/** Server-side next prompt from a fresh planning fit (used when the client's suggestion is missing or invalid). */
export function serverPrompt(ctx: ShelfContext, round: Round): Prompt | null {
  if (round.goal === "quick" || round.recap) return null;
  const p = projectContext(ctx, 64);
  return next({
    keys: p.built.keys,
    fit: p.fit,
    counts: p.built.counts,
    goal: round.goal,
    focus: round.focus,
    topN: round.topN,
    round,
    seed: scheduleSeed(ctx.shelf.revision, round.count, ctx.shelf.id),
    eligibleKeys: round.compareTier ? eligibleForRound(round, ctx.active, ctx.state.tiers) : undefined,
  });
}

export async function startRound(owner: string, shelfId: string, req: RoundRequest): Promise<Round> {
  return db().transaction(async (tx) => {
    const ctx = await shelfContext(owner, shelfId, tx, { lock: true });
    if (req.goal === "quick" && req.quickIndex != null && ctx.round?.goal === "quick") {
      const round = { ...ctx.round, quickIndex: Math.min(req.quickIndex, ctx.round.quick.length) };
      await saveRound(tx, owner, shelfId, round);
      return round;
    }
    const compareTier = req.goal === "continue" ? req.compareTier ?? null : null;
    if (!req.fresh && ctx.round && ctx.round.goal === req.goal && (req.goal !== "focus" || ctx.round.focus === req.focus) && (ctx.round.compareTier ?? null) === compareTier && !ctx.round.recap) return ctx.round;
    const active = new Set(ctx.active);
    if (req.goal === "focus" && (!req.focus || !active.has(req.focus))) throw new HttpError(422, "invalid", "That item is not available to compare in this pile.");
    if (compareTier && eligibleForRound({ compareTier }, ctx.active, ctx.state.tiers).size < 2) throw new HttpError(422, "invalid", "Assign at least two items to this tier to compare.");
    const p = await projection(ctx, tx);
    const topN = Math.max(1, Math.min(req.topN ?? defaultTopN(ctx.shelf.config, ctx.active.length), Math.max(1, ctx.active.length - 1)));
    const untiered = [...p.order, ...p.unplaced].filter((k) => active.has(k) && !ctx.state.tiers.has(k));
    const tiered = [...p.order, ...p.unplaced].filter((k) => active.has(k) && ctx.state.tiers.has(k));
    const round = newRound({ goal: req.goal, focus: req.goal === "focus" ? req.focus ?? null : null, topN, startOrder: p.order, quick: req.goal === "quick" ? [...untiered, ...tiered] : [], compareTier, startSeq: ctx.shelf.next_seq });
    round.prompt = serverPrompt(ctx, round);
    await saveRound(tx, owner, shelfId, round);
    return round;
  });
}

/**
 * A round within a tier whose current pair has left that tier (changed elsewhere since): replace
 * the pair, under the round's lock, without counting a question.
 */
export async function repairScopedPrompt(owner: string, shelfId: string): Promise<Round | null> {
  return db().transaction(async (tx) => {
    const ctx = await shelfContext(owner, shelfId, tx, { lock: true });
    const round = ctx.round;
    if (!round || validScopedPair(round, ctx.active, ctx.state.tiers)) return round;
    const repaired: Round = { ...round, prompt: null };
    repaired.prompt = serverPrompt(ctx, repaired);
    await saveRound(tx, owner, shelfId, repaired);
    return repaired;
  });
}

export type Delta = { revision: number; event: StoredEvent | null; round: Round; duplicate?: boolean };

/**
 * Append one evidence event. Idempotent per action UUID (checked before the revision), serialized per
 * shelf by row lock, validated against the current round and membership.
 */
export async function append(owner: string, shelfId: string, req: ActionRequest): Promise<Delta> {
  return db().transaction(async (tx) => {
    const ctx = await shelfContext(owner, shelfId, tx, { lock: true });
    const dup = ctx.events.find((e) => e.actionId === req.actionId);
    if (dup) return { revision: ctx.shelf.revision, event: dup, round: ctx.round ?? newRound({ goal: "continue", focus: null, topN: 10, startOrder: [] }), duplicate: true };
    if (req.revision !== ctx.shelf.revision) throw new HttpError(409, "conflict", "This pile changed on another device.", { revision: ctx.shelf.revision });

    let round = ctx.round ?? newRound({ goal: "continue", focus: null, topN: defaultTopN(ctx.shelf.config, ctx.active.length), startOrder: [] });
    const active = new Set(ctx.active);
    const known = new Set([...ctx.entities.map((e) => e.key), ...ctx.suspended]);
    let action: Action = req.action;
    /** Kept after a conflict: evidence about two items, not an answer to the current question. */
    const elsewhere = !!req.within && round.compareTier !== req.within;
    const aside = !!req.reviewed && action.t === "judge" && (elsewhere || !matchesPrompt(round, action));
    if (elsewhere && !aside) throw new HttpError(409, "stale_scope", "Another session has started in this pile.", { round });

    switch (action.t) {
      case "judge":
      case "skip":
      case "skipSide":
        if (!aside && (!matchesPrompt(round, action) || !validScopedPair(round, ctx.active, ctx.state.tiers))) throw new HttpError(409, "stale_prompt", "That comparison is no longer the current one.", { round });
        if (action.t !== "skipSide" && (!active.has(action.a) || !active.has(action.b))) throw new HttpError(422, "invalid", "Those items are not both in this pile.");
        if (action.t === "judge") {
          const scope = aside ? req.within : round.compareTier;
          if (scope && [action.a, action.b].some((k) => ctx.state.tiers.get(k) !== scope)) throw new HttpError(422, "invalid", "Those items are not both in this tier.");
          action = { t: "judge", a: action.a, b: action.b, r: action.r, ...(scope ? { scoped: true as const } : {}) };
        }
        break;
      case "exclude":
        if (action.keys.some((k) => !known.has(k) || ctx.state.excluded.has(k))) throw new HttpError(422, "invalid", "Some of those items can't be excluded.");
        break;
      case "restore":
        if (action.keys.some((k) => !ctx.state.excluded.has(k))) throw new HttpError(422, "invalid", "Some of those items are not excluded.");
        break;
      case "tier":
        if (action.keys.some((k) => !active.has(k))) throw new HttpError(422, "invalid", "Some of those items are not in this pile.");
        break;
      case "place": {
        if (action.keys.some((k) => !active.has(k))) throw new HttpError(422, "invalid", "Some of those items are not in this pile.");
        const p = projectContext(ctx, 0).projection;
        const means = new Map(p.order.map((k) => [k, p.estimates[k].mean]));
        const order = place(p.order, action.keys, action.position, active);
        action = { t: "place", keys: action.keys, position: action.position, order, targets: placementTargets(order, action.keys, means) };
        break;
      }
      case "undo": {
        const ref = req.within ? sessionUndoTarget(ctx.events, round) : undoTarget(ctx.events);
        if (ref == null) throw new HttpError(422, "nothing_to_undo", "Nothing to undo.");
        action = { t: "undo", ref };
        break;
      }
    }

    const seq = ctx.shelf.next_seq;
    await tx.query("INSERT INTO events(account_id, shelf_id, seq, action_id, payload) VALUES ($1, $2, $3, $4, $5)", [owner, shelfId, seq, req.actionId, JSON.stringify(action)]);
    const { rows } = await tx.query<{ revision: number }>(
      "UPDATE shelves SET revision = revision + 1, next_seq = next_seq + 1, last_active_at = now() WHERE id = $1 RETURNING revision",
      [shelfId],
    );
    const revision = rows[0].revision;
    const event: StoredEvent = { seq, actionId: req.actionId, action, at: new Date().toISOString() };

    // Round transition against the post-action state.
    const after: ShelfContext = { ...ctx, shelf: { ...ctx.shelf, revision }, events: [...ctx.events, event] };
    const { replay } = await import("@/domain/events");
    after.state = replay(after.events);
    after.active = ctx.entities.map((e) => e.key).filter((k) => !after.state.excluded.has(k));
    const eligibleAfter = (r: Round) => eligibleForRound(r, after.active, after.state.tiers);

    if (aside) {
      // The session on screen goes on as it was.
    } else if (action.t === "undo") {
      round = undoRound(round, action.ref!);
      if (round.prompt && !promptAllowed(round, round.prompt, eligibleAfter(round))) round = { ...round, prompt: serverPrompt(after, round) };
    } else {
      const needsPrompt = answersPrompt(action) || action.t === "exclude" || action.t === "restore" || tierRetiresPrompt(round, action);
      let candidate: Prompt | null = null;
      if (needsPrompt) {
        const provisional = afterAction(round, seq, action, null);
        if (!provisional.recap && provisional.goal !== "quick" && provisional.prompt === null) {
          candidate = promptAllowed(provisional, req.nextPrompt ?? null, eligibleAfter(provisional)) ? req.nextPrompt! : serverPrompt(after, provisional);
        }
      }
      round = afterAction(round, seq, action, candidate);
    }
    await saveRound(tx, owner, shelfId, round);
    return { revision, event, round };
  });
}

export type { EntityKey };
