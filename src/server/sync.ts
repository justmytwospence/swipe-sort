import "server-only";
import { randomUUID } from "node:crypto";
import { db, type Queryable } from "./db";
import { normalize, type RawUserBook } from "@/domain/library";
import { withToken } from "./auth";
import { BOOKS_QUERY, graphql, LIST_BOOKS_QUERY, LISTS_QUERY, ProviderError } from "./hardcover";
import { ensureAllRead } from "./shelves";

const PAGE = 100;
const MAX_ATTEMPTS = 6;
export const STALE_HOURS = 24;

export type SyncRun = {
  id: string;
  phase: "books" | "lists" | "list_books" | "done" | "failed";
  cursor: number;
  list_ids: number[];
  version: number;
  fetched: number;
  retry_at: string | null;
  attempts: number;
  error: string | null;
  finished_at: string | null;
};

export type SyncStatus = { run: Pick<SyncRun, "id" | "phase" | "fetched" | "retry_at" | "error"> | null; done: boolean; lastSyncedAt: string | null };

const ACTIVE = "phase IN ('books', 'lists', 'list_books')";

async function activeRun(owner: string, q: Queryable = db()): Promise<SyncRun | null> {
  const { rows } = await q.query<SyncRun>(`SELECT * FROM sync_runs WHERE account_id = $1 AND ${ACTIVE}`, [owner]);
  return rows[0] ? { ...rows[0], list_ids: (rows[0].list_ids ?? []).map(Number) } : null;
}

async function status(owner: string, run: SyncRun | null): Promise<SyncStatus> {
  const { rows } = await db().query<{ last_synced_at: string | null }>("SELECT last_synced_at FROM accounts WHERE id = $1", [owner]);
  const shown = run ?? (await db().query<SyncRun>("SELECT * FROM sync_runs WHERE account_id = $1 ORDER BY started_at DESC LIMIT 1", [owner])).rows[0] ?? null;
  return {
    run: shown ? { id: shown.id, phase: shown.phase, fetched: shown.fetched, retry_at: shown.retry_at, error: shown.error } : null,
    done: !run,
    lastSyncedAt: rows[0]?.last_synced_at ?? null,
  };
}

export async function syncStatus(owner: string): Promise<SyncStatus> {
  return status(owner, await activeRun(owner));
}

/** Start a full reconciliation unless one is already running. Abandoned runs (48h) are purged. */
export async function startSync(owner: string): Promise<SyncStatus> {
  await db().query(`UPDATE sync_runs SET phase = 'failed', error = 'abandoned' WHERE account_id = $1 AND ${ACTIVE} AND updated_at < now() - interval '48 hours'`, [owner]);
  await db().query("DELETE FROM sync_stage WHERE run_id IN (SELECT id FROM sync_runs WHERE account_id = $1 AND phase IN ('failed', 'done'))", [owner]);
  const existing = await activeRun(owner);
  if (existing) return status(owner, existing);
  try {
    await db().query("INSERT INTO sync_runs(id, account_id, phase) VALUES ($1, $2, 'books')", [randomUUID(), owner]);
  } catch {
    /* lost a race with another tab: the unique index keeps one run */
  }
  return status(owner, await activeRun(owner));
}

const backoff = (attempts: number) => Math.min(300, 2 ** attempts) * (0.75 + Math.random() * 0.5);

/**
 * Process one provider page of the active run. Safe to call concurrently or to retry: stage rows are
 * upserts and the cursor only advances by compare-and-swap on `version`.
 */
export async function syncPage(owner: string, hardcoverUserId: number): Promise<SyncStatus> {
  const run = await activeRun(owner);
  if (!run) return status(owner, null);
  if (run.retry_at && Date.parse(run.retry_at) > Date.now()) return status(owner, run);
  try {
    await withToken(owner, async (token) => {
      if (run.phase === "books") {
        const data = await graphql<{ user_books: RawUserBook[] }>(token, BOOKS_QUERY, { uid: hardcoverUserId, cursor: run.cursor });
        const rows = Array.isArray(data.user_books) ? data.user_books : [];
        await advance(owner, run, rows.map((r) => ({ kind: "book", id: Number(r.id), payload: r })), rows.length < PAGE ? { phase: "lists", cursor: 0 } : { cursor: maxId(rows, run.cursor) });
      } else if (run.phase === "lists") {
        const data = await graphql<{ lists: { id: number; name: string; books_count: number }[] }>(token, LISTS_QUERY, { uid: hardcoverUserId, cursor: run.cursor });
        const rows = Array.isArray(data.lists) ? data.lists : [];
        await advance(owner, run, rows.map((r) => ({ kind: "list", id: Number(r.id), payload: r })), rows.length < PAGE ? { phase: "list_books", cursor: 0, collectLists: true } : { cursor: maxId(rows, run.cursor) });
      } else {
        let rows: { id: number; list_id: number; book_id: number }[] = [];
        if (run.list_ids.length) {
          const data = await graphql<{ list_books: typeof rows }>(token, LIST_BOOKS_QUERY, { ids: run.list_ids, cursor: run.cursor });
          rows = Array.isArray(data.list_books) ? data.list_books : [];
        }
        const last = rows.length < 1000;
        await advance(owner, run, rows.map((r) => ({ kind: "list_book", id: Number(r.id), payload: r })), last ? { phase: "promote" } : { cursor: maxId(rows, run.cursor) });
      }
    });
  } catch (e) {
    if (e instanceof ProviderError && (e.kind === "rate_limited" || e.kind === "transient" || e.kind === "invalid")) {
      const attempts = run.attempts + 1;
      const delay = e.kind === "rate_limited" ? e.retryAfter ?? 30 : backoff(attempts);
      if (attempts >= MAX_ATTEMPTS) {
        // Same compare-and-swap as `advance`: a stale failure must not fail a run another call advanced,
        // and bumping the version stops a slower concurrent success from reviving the failed run.
        await db().query("UPDATE sync_runs SET phase = 'failed', error = $2, attempts = $3, version = version + 1, updated_at = now() WHERE id = $1 AND version = $4", [
          run.id,
          e.message,
          attempts,
          run.version,
        ]);
      } else {
        await db().query("UPDATE sync_runs SET retry_at = now() + ($2 || ' seconds')::interval, attempts = $3, error = $4, updated_at = now() WHERE id = $1 AND version = $5", [
          run.id,
          String(Math.ceil(delay)),
          attempts,
          e.message,
          run.version,
        ]);
      }
      return status(owner, await activeRun(owner));
    }
    throw e;
  }
  return status(owner, await activeRun(owner));
}

const maxId = (rows: { id: unknown }[], fallback: number) => rows.reduce((m, r) => Math.max(m, Number(r.id) || 0), fallback);

type Next = { phase?: "lists" | "list_books" | "promote"; cursor?: number; collectLists?: boolean };

async function advance(owner: string, run: SyncRun, staged: { kind: string; id: number; payload: unknown }[], next: Next) {
  await db().transaction(async (tx) => {
    const cur = await tx.query<{ version: number }>("SELECT version FROM sync_runs WHERE id = $1 FOR UPDATE", [run.id]);
    if (cur.rows[0]?.version !== run.version) return; // a concurrent call already handled this page
    for (const s of staged) {
      if (!Number.isFinite(s.id)) continue;
      await tx.query(
        "INSERT INTO sync_stage(run_id, account_id, kind, ext_id, payload) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (run_id, kind, ext_id) DO UPDATE SET payload = EXCLUDED.payload",
        [run.id, owner, s.kind, s.id, JSON.stringify(s.payload)],
      );
    }
    const fetched = run.fetched + (staged[0]?.kind === "book" ? staged.length : 0);
    if (next.phase === "promote") {
      await promote(tx, owner, run.id);
      await tx.query("UPDATE sync_runs SET phase = 'done', version = version + 1, fetched = $2, finished_at = now(), updated_at = now(), retry_at = NULL, error = NULL WHERE id = $1", [run.id, fetched]);
      return;
    }
    let listIds = run.list_ids;
    if (next.collectLists) listIds = (await tx.query<{ ext_id: number }>("SELECT ext_id FROM sync_stage WHERE run_id = $1 AND kind = 'list' ORDER BY ext_id", [run.id])).rows.map((r) => Number(r.ext_id));
    await tx.query(
      "UPDATE sync_runs SET phase = $2, cursor = $3, list_ids = $4, version = version + 1, fetched = $5, attempts = 0, retry_at = NULL, error = NULL, updated_at = now() WHERE id = $1",
      [run.id, next.phase ?? run.phase, next.cursor ?? run.cursor, listIds, fetched],
    );
  });
}

/** Atomically replace the reader's library with the completed staging snapshot. */
async function promote(tx: Queryable, owner: string, runId: string) {
  const books = (await tx.query<{ payload: RawUserBook }>("SELECT payload FROM sync_stage WHERE run_id = $1 AND kind = 'book'", [runId])).rows;
  const lists = (await tx.query<{ payload: { id: number; name: string; books_count: number } }>("SELECT payload FROM sync_stage WHERE run_id = $1 AND kind = 'list'", [runId])).rows;
  const listBooks = (await tx.query<{ payload: { list_id: number; book_id: number } }>("SELECT payload FROM sync_stage WHERE run_id = $1 AND kind = 'list_book'", [runId])).rows;
  const listsByBook = new Map<number, number[]>();
  for (const { payload } of listBooks) {
    const b = Number(payload.book_id), l = Number(payload.list_id);
    if (!Number.isFinite(b) || !Number.isFinite(l)) continue;
    const arr = listsByBook.get(b) ?? [];
    if (!arr.includes(l)) arr.push(l);
    listsByBook.set(b, arr);
  }
  const { rows: acct } = await tx.query<{ library_revision: number }>("UPDATE accounts SET library_revision = library_revision + 1, last_synced_at = now() WHERE id = $1 RETURNING library_revision", [owner]);
  const rev = acct[0].library_revision;
  const seenSet = new Set<number>();
  const normalized = [];
  for (const { payload } of books) {
    const base = normalize(payload);
    if (!base || seenSet.has(base.id)) continue;
    seenSet.add(base.id);
    normalized.push(base);
  }
  const seen = [...seenSet];
  for (let i = 0; i < normalized.length; i += 500) {
    const chunk = normalized.slice(i, i + 500);
    await tx.query(
      `INSERT INTO library(account_id, book_id, user_book_id, data, lists, removed_at, revision, updated_at)
       SELECT $1, u.book_id, u.user_book_id, u.data, ARRAY(SELECT jsonb_array_elements_text(u.lists)::bigint), NULL, $6, now()
         FROM unnest($2::bigint[], $3::bigint[], $4::jsonb[], $5::jsonb[]) AS u(book_id, user_book_id, data, lists)
       ON CONFLICT (account_id, book_id) DO UPDATE SET user_book_id = EXCLUDED.user_book_id, data = EXCLUDED.data, lists = EXCLUDED.lists,
         removed_at = NULL, revision = library.revision + 1, updated_at = now()`,
      [
        owner,
        chunk.map((b) => b.id),
        chunk.map((b) => b.userBookId),
        chunk.map((b) => JSON.stringify(b)),
        chunk.map((b) => JSON.stringify(listsByBook.get(b.id) ?? [])),
        rev,
      ],
    );
  }
  // Books gone from Hardcover are marked removed, never deleted: overrides and shelf evidence survive.
  await tx.query("UPDATE library SET removed_at = now(), revision = revision + 1 WHERE account_id = $1 AND removed_at IS NULL AND NOT (book_id = ANY($2::bigint[]))", [owner, seen]);
  await tx.query("DELETE FROM lists WHERE account_id = $1", [owner]);
  for (const { payload } of lists) {
    if (!Number.isFinite(Number(payload.id))) continue;
    await tx.query("INSERT INTO lists(account_id, list_id, name, books_count) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING", [
      owner,
      Number(payload.id),
      String(payload.name ?? "Untitled list").slice(0, 200),
      Number(payload.books_count) || 0,
    ]);
  }
  await tx.query("DELETE FROM sync_stage WHERE run_id = $1", [runId]);
  await ensureAllRead(tx, owner);
}
