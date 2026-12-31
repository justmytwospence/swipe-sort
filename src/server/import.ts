import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { db, type Queryable } from "./db";
import { HttpError, notFound } from "./http";
import { shelfRow } from "./shelves";
import { importImageUrl, type ImportRequest, type ImportRow, type KeyedImportRow, type RefreshRequest } from "@/domain/import";
import { describePlan, planRefresh, type PlanProblem, type RefreshPlan, type RefreshPreview, type StoredRow } from "@/domain/importRefresh";
import { tidyDetails, type ItemDetails } from "@/domain/itemDetails";
import { MediaData, mediaKey } from "@/domain/media";
import { defaultConfig, type Action, type ShelfConfig } from "@/domain/types";

export type ImportResult = { id: string; created: boolean };

const keyOf = (importId: string, key: string) => `${importId}:k:${key}`;

function rowData(r: ImportRow): MediaData {
  const subtitle = r.subtitle?.trim();
  const url = r.imageUrl?.trim() ? importImageUrl(r.imageUrl) : null;
  return MediaData.parse({ title: r.name.trim(), subtitle: subtitle ? [subtitle] : [], image: url ? { url, color: null, width: null, height: null } : null });
}

const detailsJson = (d: ItemDetails | null | undefined) => (tidyDetails(d) ? JSON.stringify(tidyDetails(d)) : null);

/**
 * Create a private, frozen `item` pile from mapped file rows, all in one transaction: the import record,
 * one `media_items` row per mapped row (source `import`, key `<importId>:k:<key>`, or `<importId>:<row>`
 * for rows without a key), the pile and its item keys, and a library revision bump. Retrying the same `importId` returns the same pile. Any failure
 * rolls everything back. Nothing about the rows is logged.
 */
export async function createImport(owner: string, input: ImportRequest): Promise<ImportResult> {
  return db().transaction(async (tx) => {
    const { rows: fresh } = await tx.query<{ id: string }>("INSERT INTO imports(id, account_id, adapter, historical) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING RETURNING id", [
      input.importId,
      owner,
      input.adapter ?? null,
      input.historical ?? false,
    ]);
    if (!fresh.length) {
      const { rows } = await tx.query<{ account_id: string }>("SELECT account_id FROM imports WHERE id = $1 FOR SHARE", [input.importId]);
      const { rows: piles } =
        rows[0]?.account_id === owner
          ? await tx.query<{ id: string }>("SELECT id FROM shelves WHERE account_id = $1 AND config->>'importId' = $2 ORDER BY created_at, id LIMIT 1", [owner, input.importId])
          : { rows: [] };
      if (!piles[0]) throw new HttpError(409, "import_conflict", "That import couldn't be saved. Try importing the file again.");
      return { id: piles[0].id, created: false };
    }

    const { id } = await insertImportedPile(tx, owner, {
      importId: input.importId,
      name: input.name.trim(),
      question: input.question.trim(),
      rows: input.rows.map((r, i) => ({ key: r.key ? keyOf(input.importId, r.key) : `${input.importId}:${i}`, data: rowData(r), details: r.details })),
    });
    return { id, created: true };
  });
}

/**
 * The rows of a new import, the frozen pile over them and its items, in the caller's transaction (which
 * has made the import record). `ids` are the rows' local ids, in the order given.
 */
export async function insertImportedPile(tx: Queryable, owner: string, p: { importId: string; name: string; question: string; rows: { key: string; data: MediaData; details?: ItemDetails | null }[] }): Promise<{ id: string; ids: number[] }> {
  const keys = p.rows.map((r) => r.key);
  const { rows: inserted } = await tx.query<{ id: string; external_key: string }>(
    `INSERT INTO media_items(account_id, source, unit, external_key, data, details)
     SELECT $1, 'import', 'item', u.key, u.data, u.details FROM unnest($2::text[], $3::jsonb[], $4::jsonb[]) WITH ORDINALITY AS u(key, data, details, n) ORDER BY u.n
     RETURNING id, external_key`,
    [owner, keys, p.rows.map((r) => JSON.stringify(r.data)), p.rows.map((r) => detailsJson(r.details))],
  );
  const byKey = new Map(inserted.map((r) => [r.external_key, Number(r.id)]));
  const ids = keys.map((k) => byKey.get(k)!);

  const id = randomUUID();
  const config = defaultConfig({ unit: "item", importId: p.importId, membership: { mode: "frozen", bookIds: ids } });
  await tx.query("INSERT INTO shelves(id, account_id, name, question, config) VALUES ($1, $2, $3, $4, $5)", [id, owner, p.name, p.question, JSON.stringify(config)]);
  await tx.query("INSERT INTO entities(account_id, shelf_id, key, seed) SELECT $1, $2, k, NULL FROM unnest($3::text[]) AS k ON CONFLICT DO NOTHING", [owner, id, ids.map(mediaKey)]);
  await tx.query("UPDATE accounts SET library_revision = library_revision + 1 WHERE id = $1", [owner]);
  return { id, ids };
}

// ---------------------------------------------------------------------------
// Updating a pile from a newer version of its file

type ImportRecord = { id: string; revision: number; adapter: string | null; historical: boolean; last_request: string | null; last_result: RefreshResult | null };

export type ImportInfo = Pick<ImportRecord, "id" | "revision" | "adapter" | "historical"> & {
  /** Whether every row has a stable key, so a newer file can be matched without your help. */
  keyed: boolean;
  rows: { id: number; name: string; subtitle: string | null; removed: boolean }[];
};

export type RefreshResult = {
  id: string;
  revision: number;
  /** New imports made for the other piles that shared this one, so the browser can copy its secret. */
  copies: string[];
};

async function importRecord(q: Queryable, owner: string, id: string, lock = false): Promise<ImportRecord> {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw notFound();
  const { rows } = await q.query<ImportRecord>(`SELECT id, revision, adapter, historical, last_request, last_result FROM imports WHERE account_id = $1 AND id = $2 ${lock ? "FOR UPDATE" : ""}`, [owner, id]);
  if (!rows[0]) throw notFound();
  return rows[0];
}

async function storedRows(q: Queryable, owner: string, importId: string): Promise<StoredRow[]> {
  const { rows } = await q.query<{ id: string; external_key: string; data: unknown; details: ItemDetails | null; removed: boolean }>(
    "SELECT id, external_key, data, details, removed_at IS NOT NULL AS removed FROM media_items WHERE account_id = $1 AND source = 'import' AND external_key LIKE $2 ORDER BY id",
    [owner, `${importId}:%`],
  );
  return rows.map((r) => {
    const d = MediaData.parse(r.data);
    const [, kind, key] = r.external_key.split(":");
    return { id: Number(r.id), key: kind === "k" ? key : null, name: d.title, subtitle: d.subtitle[0] ?? null, image: d.image?.url ?? null, details: r.details, removed: r.removed };
  });
}

export async function importInfo(owner: string, id: string): Promise<ImportInfo> {
  const { revision, adapter, historical } = await importRecord(db(), owner, id);
  const rows = await storedRows(db(), owner, id);
  return { id, revision, adapter, historical, keyed: rows.every((r) => r.key != null), rows: rows.map(({ id, name, subtitle, removed }) => ({ id, name, subtitle, removed })) };
}

const PLAN_PROBLEM: Record<PlanProblem, string> = {
  unknown_row: "Some of those matches aren't in this pile any more. Start again from the file.",
  duplicate_key: "Two items were matched to the same row. Check the matches.",
  nothing_matches: "Nothing in this file matches this pile, so it was left alone. Choose the newer version of the same file.",
};

/** The pile being updated, what would change, and the other piles made from the same import. */
async function prepare(q: Queryable, owner: string, importId: string, input: RefreshRequest, lock: boolean) {
  const record = await importRecord(q, owner, importId, lock);
  const shelf = await shelfRow(owner, input.pile, q, lock);
  if (shelf.config.importId !== importId) throw notFound();
  const plan = planRefresh(await storedRows(q, owner, importId), input.rows as KeyedImportRow[], input.links, input.keepMissing, input.sameSource);
  if (typeof plan === "string") throw new HttpError(422, plan, PLAN_PROBLEM[plan]);
  const { rows: others } = await q.query<{ id: string }>("SELECT id FROM shelves WHERE account_id = $1 AND config->>'importId' = $2 AND id <> $3 ORDER BY created_at, id", [owner, importId, shelf.id]);
  const digest = createHash("sha256")
    .update(JSON.stringify([importId, record.revision, shelf.id, input.rows.map((r) => [r.key, r.name, r.subtitle ?? null, r.imageUrl ?? null, tidyDetails(r.details)]), (input.links ?? []).map((l) => [l.id, l.key]), !!input.keepMissing, !!input.sameSource, others.map((o) => o.id)]))
    .digest("base64url");
  return { record, shelf, plan, others: others.map((o) => o.id), digest };
}

export async function previewRefresh(owner: string, importId: string, input: RefreshRequest): Promise<RefreshPreview> {
  const { record, plan, others, digest } = await prepare(db(), owner, importId, input, false);
  return { digest, revision: record.revision, ...describePlan(plan), otherPiles: others.length };
}

/**
 * Apply a previewed update in one transaction. An item that is still in the file keeps its local id, so
 * every comparison, tier and place it has stays; one that is gone is only hidden, and gets them back if
 * a later file has it again. Other piles made from the same import are given their own copy first.
 */
export async function applyRefresh(owner: string, importId: string, input: RefreshRequest): Promise<RefreshResult> {
  if (!input.requestId || !input.digest) throw new HttpError(422, "invalid", "Preview the update first.");
  return db().transaction(async (tx) => {
    const before = await importRecord(tx, owner, importId, true);
    if (before.last_request === input.requestId && before.last_result) return before.last_result;
    const { record, shelf, plan, others, digest } = await prepare(tx, owner, importId, input, true);
    if (digest !== input.digest) throw new HttpError(409, "stale_preview", "This pile changed since you looked. Check the changes again.");
    if (record.historical && !input.confirmHistorical) throw new HttpError(409, "historical", "This is a past season. Confirm that you want to change it.");

    const copies: string[] = [];
    for (const other of others) copies.push(await splitImport(tx, owner, importId, other));
    await applyRows(tx, owner, importId, plan, !!input.links?.length);
    const added = await addRows(tx, owner, importId, plan.added);

    const config: ShelfConfig = shelf.config.membership.mode === "frozen" ? { ...shelf.config, membership: { mode: "frozen", bookIds: [...shelf.config.membership.bookIds, ...added] } } : shelf.config;
    await tx.query("UPDATE shelves SET config = $3, revision = revision + 1 WHERE account_id = $1 AND id = $2", [owner, shelf.id, JSON.stringify(config)]);
    const gone = plan.removed.map((r) => mediaKey(r.id));
    await tx.query("DELETE FROM rounds WHERE shelf_id = $1 AND (data->'prompt'->>'a' = ANY($2::text[]) OR data->'prompt'->>'b' = ANY($2::text[]))", [shelf.id, gone]);
    await tx.query("UPDATE accounts SET library_revision = library_revision + 1 WHERE id = $1", [owner]);
    const result: RefreshResult = { id: shelf.id, revision: record.revision + 1, copies };
    await tx.query("UPDATE imports SET revision = revision + 1, last_request = $3, last_result = $4 WHERE account_id = $1 AND id = $2", [owner, importId, input.requestId, JSON.stringify(result)]);
    return result;
  });
}

async function applyRows(tx: Queryable, owner: string, importId: string, plan: RefreshPlan, relinked: boolean) {
  if (relinked) {
    // The old keys came from another secret: park them all, so a new one can't collide with them.
    await tx.query("UPDATE media_items SET external_key = $2 || ':old-' || id WHERE account_id = $1 AND source = 'import' AND external_key LIKE $2 || ':%'", [owner, importId]);
  }
  const write = plan.kept.filter((k) => relinked || k.changed || k.returning);
  if (write.length)
    await tx.query(
      `UPDATE media_items m SET external_key = u.key, data = u.data, details = u.details, removed_at = NULL, updated_at = now()
         FROM unnest($2::bigint[], $3::text[], $4::jsonb[], $5::jsonb[]) AS u(id, key, data, details) WHERE m.account_id = $1 AND m.id = u.id`,
      [owner, write.map((k) => k.id), write.map((k) => keyOf(importId, k.row.key)), write.map((k) => JSON.stringify(rowData(k.row))), write.map((k) => detailsJson(k.row.details))],
    );
  if (plan.removed.length) await tx.query("UPDATE media_items SET removed_at = now(), updated_at = now() WHERE account_id = $1 AND id = ANY($2::bigint[])", [owner, plan.removed.map((r) => r.id)]);
}

async function addRows(tx: Queryable, owner: string, importId: string, rows: KeyedImportRow[]): Promise<number[]> {
  if (!rows.length) return [];
  const { rows: out } = await tx.query<{ id: string; external_key: string }>(
    `INSERT INTO media_items(account_id, source, unit, external_key, data, details)
     SELECT $1, 'import', 'item', u.key, u.data, u.details FROM unnest($2::text[], $3::jsonb[], $4::jsonb[]) WITH ORDINALITY AS u(key, data, details, n) ORDER BY u.n
     RETURNING id, external_key`,
    [owner, rows.map((r) => keyOf(importId, r.key)), rows.map((r) => JSON.stringify(rowData(r))), rows.map((r) => detailsJson(r.details))],
  );
  return out.map((r) => Number(r.id)).sort((a, b) => a - b);
}

/** Give one pile its own copy of an import it shares, with all its evidence, and return the new import. */
async function splitImport(tx: Queryable, owner: string, importId: string, pile: string): Promise<string> {
  const shelf = await shelfRow(owner, pile, tx, true);
  const copy = randomUUID();
  await tx.query("INSERT INTO imports(id, account_id, revision, adapter, historical) SELECT $3, account_id, revision, adapter, historical FROM imports WHERE account_id = $1 AND id = $2", [owner, importId, copy]);
  const { rows: made } = await tx.query<{ from_id: string; to_id: string }>(
    `WITH src AS (SELECT id, unit, substr(external_key, length($2) + 1) AS rest, data, details, removed_at FROM media_items WHERE account_id = $1 AND source = 'import' AND external_key LIKE $2 || ':%'),
          ins AS (INSERT INTO media_items(account_id, source, unit, external_key, data, details, removed_at) SELECT $1, 'import', unit, $3 || rest, data, details, removed_at FROM src ORDER BY id RETURNING id, external_key)
     SELECT src.id AS from_id, ins.id AS to_id FROM src JOIN ins ON ins.external_key = $3 || src.rest`,
    [owner, importId, copy],
  );
  const ids = new Map(made.map((r) => [Number(r.from_id), Number(r.to_id)]));
  const keys = new Map(made.map((r) => [mediaKey(Number(r.from_id)), mediaKey(Number(r.to_id))]));
  const id = (x: number) => ids.get(x) ?? x;
  const c = shelf.config;
  const config: ShelfConfig = { ...c, importId: copy, include: c.include.map(id), omit: c.omit.map(id), membership: c.membership.mode === "frozen" ? { mode: "frozen", bookIds: c.membership.bookIds.map(id) } : c.membership };
  await tx.query("UPDATE shelves SET config = $3, revision = revision + 1 WHERE account_id = $1 AND id = $2", [owner, pile, JSON.stringify(config)]);
  await tx.query("UPDATE entities e SET key = u.to_key FROM unnest($2::text[], $3::text[]) AS u(from_key, to_key) WHERE e.shelf_id = $1 AND e.key = u.from_key", [pile, [...keys.keys()], [...keys.values()]]);
  const { rows: events } = await tx.query<{ seq: number; payload: Action }>("SELECT seq, payload FROM events WHERE shelf_id = $1", [pile]);
  if (events.length)
    await tx.query("UPDATE events e SET payload = u.payload FROM unnest($2::int[], $3::jsonb[]) AS u(seq, payload) WHERE e.shelf_id = $1 AND e.seq = u.seq", [pile, events.map((e) => e.seq), events.map((e) => JSON.stringify(rekey(e.payload, keys)))]);
  await tx.query("DELETE FROM rounds WHERE shelf_id = $1", [pile]);
  await tx.query("DELETE FROM projections WHERE shelf_id = $1", [pile]);
  return copy;
}

/** The same action about the copied items. */
export function rekey(a: Action, keys: ReadonlyMap<string, string>): Action {
  const k = (x: string) => keys.get(x) ?? x;
  switch (a.t) {
    case "judge":
    case "skip":
      return { ...a, a: k(a.a), b: k(a.b) };
    case "skipSide":
      return { ...a, key: k(a.key), other: k(a.other) };
    case "exclude":
    case "restore":
      return { ...a, keys: a.keys.map(k) };
    case "tier":
      return { ...a, keys: a.keys.map(k), before: a.before == null ? a.before : k(a.before) };
    case "place":
      return { ...a, keys: a.keys.map(k), ...(a.order ? { order: a.order.map(k) } : {}), ...(a.targets ? { targets: Object.fromEntries(Object.entries(a.targets).map(([x, v]) => [k(x), v])) } : {}) };
    case "undo":
      return a;
  }
}
