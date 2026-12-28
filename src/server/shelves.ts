import "server-only";
import { randomUUID } from "node:crypto";
import { db, type Queryable } from "./db";
import { loadBooks, loadLists, loadMedia, removeImportIfUnused } from "./library";
import { HttpError, notFound } from "./http";
import { group, mediaEntities } from "@/domain/entities";
import { replay, type ShelfState } from "@/domain/events";
import { newRound, validScopedPair } from "@/domain/round";
import { resolve, resolveMedia, validateConfig, validateRule } from "@/domain/rules";
import { isMedia, mediaIdOf, normalizedRating, unitOf, type LibraryItem, type MediaItem } from "@/domain/media";
import { DEFAULT_QUESTION, defaultConfig, ShelfConfig, UNITS, type Book, type Entity, type EntityKey, type ListRef, type Projection, type Round, type ShelfInput, type StoredEvent, type Unit } from "@/domain/types";
import { copiedPrior, ENGINE_VERSION, ratingPrior } from "@/engine/model";
import { project, type Projected } from "@/engine/project";

export type ShelfRow = { id: string; account_id: string; name: string; question: string; config: ShelfConfig; revision: number; next_seq: number; created_at: string; last_active_at: string };

export type ShelfContext = {
  shelf: ShelfRow;
  unit: Unit;
  /** The owner's book library (books piles only; empty otherwise). */
  books: Book[];
  /** The library this pile draws from: books, or the owner's items of the pile's unit (removed included). */
  items: LibraryItem[];
  entities: Entity[];
  /** Keys with evidence or seeds on this shelf that are no longer members (kept, not compared). */
  suspended: EntityKey[];
  unavailable: number[];
  collisions: ReturnType<typeof group>["collisions"];
  seeds: Map<EntityKey, number | null>;
  events: StoredEvent[];
  state: ShelfState;
  active: EntityKey[];
  round: Round | null;
  libraryRevision: number;
};

export const defaultTopN = (config: ShelfConfig, size: number) => Math.max(1, Math.min(config.topN ?? 10, Math.max(1, size - 1)));

function parseConfig(raw: unknown): ShelfConfig {
  return ShelfConfig.parse(raw);
}

export async function shelfRow(owner: string, id: string, q: Queryable = db(), lock = false): Promise<ShelfRow> {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw notFound();
  const { rows } = await q.query<ShelfRow>(`SELECT * FROM shelves WHERE account_id = $1 AND id = $2 ${lock ? "FOR UPDATE" : ""}`, [owner, id]);
  if (!rows[0]) throw notFound();
  return { ...rows[0], config: parseConfig(rows[0].config) };
}

/** Per-request library cache, keyed by owner and unit (and import for `item`); never shared across requests. */
export type PileCache = Map<string, Promise<LibraryItem[]>>;

/** The library a config draws from: the owner's books, every item of its unit, or one import's rows. */
export function pileLibrary(owner: string, config: ShelfConfig, q: Queryable = db(), cache?: PileCache): Promise<LibraryItem[]> {
  const unit = unitOf(config);
  const importId = unit === "item" ? (config.importId ?? null) : null;
  const key = `${owner}:${unit}:${importId ?? ""}`;
  const hit = cache?.get(key);
  if (hit) return hit;
  const load: Promise<LibraryItem[]> = unit === "book" ? loadBooks(owner, q) : unit === "item" && !importId ? Promise.resolve([]) : loadMedia(owner, unit, q, importId);
  cache?.set(key, load);
  return load;
}

export type PileResolution = {
  unit: Unit;
  /** The library the pile draws from (see `pileLibrary`). */
  items: LibraryItem[];
  members: LibraryItem[];
  unavailable: number[];
  omitted: number[];
  entities: Entity[];
  collisions: ReturnType<typeof group>["collisions"];
};

/**
 * The one membership dispatcher: books resolve and group as before; other units filter by unit (and
 * import), apply the same rule/include/omit/frozen semantics and become ungrouped `m:` items.
 */
export async function resolvePile(owner: string, config: ShelfConfig, q: Queryable = db(), cache?: PileCache): Promise<PileResolution> {
  const unit = unitOf(config);
  const items = await pileLibrary(owner, config, q, cache);
  if (unit === "book") {
    const m = resolve(config, items as Book[]);
    const g = group(m.members, config.grouping);
    return { unit, items, members: m.members, unavailable: m.unavailable, omitted: m.omitted, entities: g.entities, collisions: g.collisions };
  }
  const m = resolveMedia(config, items as MediaItem[]);
  return { unit, items, members: m.members, unavailable: m.unavailable, omitted: m.omitted, entities: mediaEntities(m.members).entities, collisions: [] };
}

/** Everything about one shelf, reconciled against the current library. */
export async function shelfContext(owner: string, id: string, q: Queryable = db(), opts: { lock?: boolean; cache?: PileCache } = {}): Promise<ShelfContext> {
  const shelf = await shelfRow(owner, id, q, opts.lock);
  const pile = await resolvePile(owner, shelf.config, q, opts.cache);
  const grouped = { entities: pile.entities, collisions: pile.collisions };
  await ensureEntities(q, owner, shelf, grouped.entities, pile.items);
  const { rows: entRows } = await q.query<{ key: string; seed: number | null }>("SELECT key, seed FROM entities WHERE shelf_id = $1", [shelf.id]);
  const seeds = new Map(entRows.map((r) => [r.key, r.seed == null ? null : Number(r.seed)]));
  const { rows: evRows } = await q.query<{ seq: number; action_id: string; payload: StoredEvent["action"]; created_at: string }>(
    "SELECT seq, action_id, payload, created_at FROM events WHERE shelf_id = $1 ORDER BY seq",
    [shelf.id],
  );
  const events: StoredEvent[] = evRows.map((r) => ({ seq: r.seq, actionId: r.action_id, action: r.payload, at: new Date(r.created_at).toISOString() }));
  const state = replay(events);
  const memberKeys = new Set(grouped.entities.map((e) => e.key));
  const evidenceKeys = new Set<string>([...seeds.keys()]);
  for (const j of state.judgments) (evidenceKeys.add(j.a), evidenceKeys.add(j.b));
  for (const k of state.tiers.keys()) evidenceKeys.add(k);
  const suspended = [...evidenceKeys].filter((k) => !memberKeys.has(k)).sort();
  const active = grouped.entities.map((e) => e.key).filter((k) => !state.excluded.has(k));
  const { rows: roundRows } = await q.query<{ data: Round }>("SELECT data FROM rounds WHERE shelf_id = $1", [shelf.id]);
  const { rows: acct } = await q.query<{ library_revision: number }>("SELECT library_revision FROM accounts WHERE id = $1", [owner]);
  return {
    shelf,
    unit: pile.unit,
    books: pile.unit === "book" ? (pile.items as Book[]) : [],
    items: pile.items,
    entities: grouped.entities,
    suspended,
    unavailable: pile.unavailable,
    collisions: grouped.collisions,
    seeds,
    events,
    state,
    active,
    round: roundRows[0]?.data ?? null,
    libraryRevision: acct[0]?.library_revision ?? 0,
  };
}

/** Record first sight of each competitor, with its seed under the shelf's starting point. */
async function ensureEntities(q: Queryable, owner: string, shelf: ShelfRow, entities: Entity[], items: LibraryItem[]) {
  if (!entities.length) return;
  const { rows } = await q.query<{ key: string }>("SELECT key FROM entities WHERE shelf_id = $1", [shelf.id]);
  const known = new Set(rows.map((r) => r.key));
  const fresh = entities.filter((e) => !known.has(e.key));
  if (!fresh.length) return;
  const byId = new Map(items.map((b) => [b.id, b]));
  const seedFor = (e: Entity): number | null => {
    if (shelf.config.seed.kind !== "ratings") return null;
    // Books keep Hardcover's 0–5 rating; provider ratings are normalized to 0–5 (Trakt 1–10 halves).
    const ratings = e.bookIds.map((id) => { const it = byId.get(id); return it ? normalizedRating(it) : null; }).filter((r): r is number => r != null && r > 0);
    return ratings.length ? ratingPrior(ratings.reduce((a, b) => a + b, 0) / ratings.length) : null;
  };
  await q.query(
    "INSERT INTO entities(account_id, shelf_id, key, seed) SELECT $1, $2, u.key, u.seed FROM unnest($3::text[], $4::float8[]) AS u(key, seed) ON CONFLICT DO NOTHING",
    [owner, shelf.id, fresh.map((e) => e.key), fresh.map(seedFor)],
  );
}

export function projectContext(ctx: ShelfContext, draws = 256): Projected {
  return project({
    active: ctx.active,
    seeds: ctx.seeds,
    state: ctx.state,
    topN: defaultTopN(ctx.shelf.config, ctx.active.length),
    revision: ctx.shelf.revision,
    draws,
  });
}

/** Authoritative projection, recomputed lazily from evidence and cached per (revision, library revision). */
export async function projection(ctx: ShelfContext, q: Queryable = db()): Promise<Projection> {
  const { rows } = await q.query<{ revision: number; library_revision: number; engine: string; data: Projection }>(
    "SELECT revision, library_revision, engine, data FROM projections WHERE shelf_id = $1",
    [ctx.shelf.id],
  );
  const hit = rows[0];
  if (hit && hit.revision === ctx.shelf.revision && hit.library_revision === ctx.libraryRevision && hit.engine === ENGINE_VERSION) return hit.data;
  const p = projectContext(ctx).projection;
  await q.query(
    `INSERT INTO projections(shelf_id, revision, library_revision, engine, data, updated_at) VALUES ($1, $2, $3, $4, $5, now())
     ON CONFLICT (shelf_id) DO UPDATE SET revision = EXCLUDED.revision, library_revision = EXCLUDED.library_revision, engine = EXCLUDED.engine, data = EXCLUDED.data, updated_at = now()`,
    [ctx.shelf.id, ctx.shelf.revision, ctx.libraryRevision, ENGINE_VERSION, JSON.stringify(p)],
  );
  return p;
}

export type ShelfSummary = {
  id: string;
  /** What the pile compares (books for every pile saved before SwipeSort). */
  unit: Unit;
  /** File import of an imported (`item`) pile; null otherwise. */
  importId: string | null;
  name: string;
  question: string;
  lastActiveAt: string;
  size: number;
  placed: number;
  unplaced: number;
  judgments: number;
  top: Pick<Entity, "key" | "name" | "authors" | "covers" | "kind" | "bookIds">[];
  /** True when `top` is a preview of unranked entries rather than the ranking. */
  preview: boolean;
  shared: boolean;
};

export async function listShelves(owner: string): Promise<ShelfSummary[]> {
  const { rows } = await db().query<{ id: string; unit: string | null; shared: boolean }>(
    "SELECT s.id, s.config->>'unit' AS unit, (sh.shelf_id IS NOT NULL) AS shared FROM shelves s LEFT JOIN shares sh ON sh.shelf_id = s.id WHERE s.account_id = $1 ORDER BY s.last_active_at DESC",
    [owner],
  );
  if (!rows.length) return [];
  const cache: PileCache = new Map();
  const out: ShelfSummary[] = [];
  for (const r of rows) {
    // Made by a newer build (this one was rolled back): leave it out rather than fail the whole list.
    if (r.unit != null && !(UNITS as readonly string[]).includes(r.unit)) continue;
    const ctx = await shelfContext(owner, r.id, db(), { cache });
    const p = await projection(ctx);
    const byKey = new Map(ctx.entities.map((e) => [e.key, e]));
    out.push({
      id: ctx.shelf.id,
      unit: ctx.unit,
      importId: ctx.shelf.config.importId ?? null,
      name: ctx.shelf.name,
      question: ctx.shelf.question,
      lastActiveAt: new Date(ctx.shelf.last_active_at).toISOString(),
      size: ctx.active.length,
      placed: p.order.length,
      unplaced: p.unplaced.length,
      judgments: ctx.state.judgments.length,
      preview: p.order.length === 0,
      top: (p.order.length ? p.order : p.unplaced).slice(0, 8).map((k) => byKey.get(k)).filter((e): e is Entity => !!e).map((e) => ({ key: e.key, name: e.name, authors: e.authors, covers: e.covers.slice(0, 3), kind: e.kind, bookIds: e.bookIds })),
      shared: r.shared,
    });
  }
  return out;
}

const invalid = (message: string, code = "invalid_rule") => new HttpError(422, code, message);

/** Lock (shared) the import an imported pile refers to, so its rows can't be cleaned up underneath. */
async function lockImport(tx: Queryable, owner: string, importId: string, mode: "SHARE" | "UPDATE"): Promise<boolean> {
  const { rows } = await tx.query(`SELECT id FROM imports WHERE account_id = $1 AND id = $2 FOR ${mode}`, [owner, importId]);
  return rows.length > 0;
}

/** Non-book member ids (frozen, include, omit) must be the owner's items of the pile's unit and import. */
function checkMediaIds(config: ShelfConfig, items: LibraryItem[]) {
  if (unitOf(config) === "book") return;
  const unit = unitOf(config);
  const ok = new Set(items.filter((i) => isMedia(i) && i.unit === unit && (unit !== "item" || i.importId === config.importId)).map((i) => i.id));
  const ids = [...config.include, ...config.omit, ...(config.membership.mode === "frozen" ? config.membership.bookIds : [])];
  if (ids.some((id) => !ok.has(id))) throw invalid("Some of those items aren't in this library.", "invalid_members");
}

/** Validate a non-book or book config for creation or edit (rule fields per unit, import, grouping, ids). */
async function checkConfig(tx: Queryable, owner: string, config: ShelfConfig, cache: PileCache) {
  const err = validateConfig(config);
  if (err) throw invalid(err);
  if (config.importId && !(await lockImport(tx, owner, config.importId, "SHARE"))) throw invalid("That import no longer exists.", "invalid_import");
  checkMediaIds(config, await pileLibrary(owner, config, tx, cache));
}

export async function createShelf(owner: string, input: ShelfInput): Promise<string> {
  const err = validateRule(input.config.rule, unitOf(input.config));
  if (err) throw new HttpError(422, "invalid_rule", err);
  return db().transaction(async (tx) => {
    const id = randomUUID();
    const config = { ...input.config };
    const cache: PileCache = new Map();
    await checkConfig(tx, owner, config, cache);
    if (config.membership.mode === "frozen" && !config.membership.bookIds.length) {
      const live = await resolvePile(owner, { ...config, membership: { mode: "live" } }, tx, cache);
      config.membership = { mode: "frozen", bookIds: live.members.map((b) => b.id) };
    }
    let snapshot: Map<string, number> | null = null;
    if (config.seed.kind === "shelf") {
      const src = await shelfContext(owner, config.seed.shelfId, tx, { cache });
      if (src.unit !== unitOf(config) || (src.shelf.config.importId ?? null) !== (config.importId ?? null))
        throw invalid("Copy a starting point from a pile of the same type.", "invalid_seed");
      const p = projectContext(src).projection;
      const placed = p.order.map((k) => p.estimates[k].mean);
      const center = placed.length ? placed.reduce((a, b) => a + b, 0) / placed.length : 0;
      snapshot = new Map(p.order.map((k) => [k, copiedPrior(p.estimates[k].mean - center)]));
      config.seed = { kind: "shelf", shelfId: src.shelf.id, name: src.shelf.name };
    }
    await tx.query("INSERT INTO shelves(id, account_id, name, question, config) VALUES ($1, $2, $3, $4, $5)", [id, owner, input.name, input.question, JSON.stringify(config)]);
    if (snapshot) {
      const keys = (await resolvePile(owner, config, tx, cache)).entities.map((e) => e.key);
      await tx.query(
        "INSERT INTO entities(account_id, shelf_id, key, seed) SELECT $1, $2, u.key, u.seed FROM unnest($3::text[], $4::float8[]) AS u(key, seed) ON CONFLICT DO NOTHING",
        [owner, id, keys, keys.map((k) => snapshot!.get(k) ?? null)],
      );
    }
    return id;
  });
}

export async function editShelf(
  owner: string,
  id: string,
  body: { revision: number; name?: string; question?: string; config?: ShelfConfig; questionChange?: "keep" },
): Promise<{ revision: number }> {
  return db().transaction(async (tx) => {
    const shelf = await shelfRow(owner, id, tx, true);
    if (shelf.revision !== body.revision) throw new HttpError(409, "conflict", "This pile changed on another device. Reload to see the latest.", { revision: shelf.revision });
    if (body.question && body.question !== shelf.question) {
      const { rows } = await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM events WHERE shelf_id = $1 AND payload->>'t' = 'judge'", [id]);
      if (rows[0].n > 0 && body.questionChange !== "keep")
        throw new HttpError(409, "question_change", "This pile already has judgments for its current question. Keep them, or start a new pile for the new question.");
    }
    let config = shelf.config;
    if (body.config) {
      // The unit and import are fixed at creation: saved evidence is never reinterpreted.
      if (unitOf(body.config) !== unitOf(shelf.config) || (body.config.importId ?? null) !== (shelf.config.importId ?? null))
        throw new HttpError(422, "immutable_unit", "A pile's type can't change. Start a new pile instead.");
      const err = validateRule(body.config.rule, unitOf(body.config));
      if (err) throw new HttpError(422, "invalid_rule", err);
      if (unitOf(body.config) !== "book") await checkConfig(tx, owner, body.config, new Map());
      config = { ...body.config, seed: shelf.config.seed }; // the starting point is fixed at creation
    }
    const { rows } = await tx.query<{ revision: number }>(
      "UPDATE shelves SET name = $3, question = $4, config = $5, revision = revision + 1, last_active_at = now() WHERE account_id = $1 AND id = $2 RETURNING revision",
      [owner, id, body.name ?? shelf.name, body.question ?? shelf.question, JSON.stringify(config)],
    );
    await tx.query("DELETE FROM rounds WHERE shelf_id = $1", [id]);
    return { revision: rows[0].revision };
  });
}

/** Delete a pile; an import's rows go with the last pile that refers to it. */
export async function deleteShelf(owner: string, id: string): Promise<void> {
  await db().transaction(async (tx) => {
    const shelf = await shelfRow(owner, id, tx);
    const importId = shelf.config.importId;
    if (importId) await lockImport(tx, owner, importId, "UPDATE");
    await tx.query("DELETE FROM shelves WHERE account_id = $1 AND id = $2", [owner, id]);
    if (importId) await removeImportIfUnused(tx, owner, importId);
  });
}

/** Creates "All read" once, after the first successful sync. */
export async function ensureAllRead(q: Queryable, owner: string): Promise<void> {
  const { rows } = await q.query<{ all_read_created: boolean }>("UPDATE accounts SET all_read_created = true WHERE id = $1 AND all_read_created = false RETURNING all_read_created", [owner]);
  if (!rows.length) return;
  const config = defaultConfig({ rule: { kind: "group", mode: "all", children: [{ field: "status", op: "in", values: [3] }] } });
  await q.query("INSERT INTO shelves(id, account_id, name, question, config) VALUES ($1, $2, $3, $4, $5)", [randomUUID(), owner, "All read", DEFAULT_QUESTION, JSON.stringify(config)]);
}

export type ShelfPayload = {
  shelf: { id: string; name: string; question: string; config: ShelfConfig; revision: number; lastActiveAt: string };
  /** What the pile compares; books for every pile saved before SwipeSort. */
  unit: Unit;
  /**
   * Non-book piles only: the library items the pile refers to (members, frozen, included, omitted and
   * suspended ids, removed ones flagged). Book piles keep using the client's book library instead.
   */
  items?: MediaItem[];
  entities: Entity[];
  suspended: EntityKey[];
  unavailable: number[];
  collisions: ShelfContext["collisions"];
  seeds: Record<EntityKey, number | null>;
  events: StoredEvent[];
  round: Round;
  projection: Projection;
  libraryRevision: number;
  lists: ListRef[];
  share: { publishedAt: string; options: unknown } | null;
};

export async function loadShelf(owner: string, id: string): Promise<ShelfPayload> {
  const ctx = await shelfContext(owner, id);
  const p = await projection(ctx);
  let round = ctx.round;
  if (!round) {
    const { startRound } = await import("./actions");
    round = await startRound(owner, id, { goal: "continue" });
  } else if (!validScopedPair(round, ctx.active, ctx.state.tiers)) {
    const { repairScopedPrompt } = await import("./actions");
    round = (await repairScopedPrompt(owner, id)) ?? round;
  }
  const { rows: share } = await db().query<{ published_at: string; options: unknown }>("SELECT published_at, options FROM shares WHERE shelf_id = $1", [id]);
  await db().query("UPDATE shelves SET last_active_at = now() WHERE id = $1", [id]);
  const media = ctx.unit === "book" ? null : referencedItems(ctx);
  return {
    shelf: { id: ctx.shelf.id, name: ctx.shelf.name, question: ctx.shelf.question, config: ctx.shelf.config, revision: ctx.shelf.revision, lastActiveAt: new Date(ctx.shelf.last_active_at).toISOString() },
    unit: ctx.unit,
    ...(media ? { items: media } : {}),
    entities: ctx.entities,
    suspended: ctx.suspended,
    unavailable: ctx.unavailable,
    collisions: ctx.collisions,
    seeds: Object.fromEntries(ctx.seeds),
    events: ctx.events,
    round,
    projection: p,
    libraryRevision: ctx.libraryRevision,
    lists: ctx.unit === "book" ? await loadLists(owner) : [],
    share: share[0] ? { publishedAt: new Date(share[0].published_at).toISOString(), options: share[0].options } : null,
  };
}

/** Items a non-book pile refers to by id, through membership, manual adjustments or kept evidence. */
function referencedItems(ctx: ShelfContext): MediaItem[] {
  const c = ctx.shelf.config;
  const ids = new Set<number>([...ctx.entities.flatMap((e) => e.bookIds), ...c.include, ...c.omit, ...ctx.unavailable]);
  if (c.membership.mode === "frozen") for (const id of c.membership.bookIds) ids.add(id);
  for (const k of ctx.suspended) {
    const id = mediaIdOf(k);
    if (id != null) ids.add(id);
  }
  return (ctx.items as MediaItem[]).filter((i) => ids.has(i.id) && (i.unit !== "item" || i.importId === c.importId));
}

export { newRound };
