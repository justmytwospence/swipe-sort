import "server-only";
// Resumable Trakt library sync, one provider page per request (the pattern of `sync.ts`).
//
// A run walks history (movies, episodes), ratings and the four watchlists page by page, staging each
// raw page under (run, phase, page); then fetches season counts for shows with recorded plays; then
// normalizes everything and promotes movies, shows, seasons and episodes in one transaction. Nothing
// is promoted from an incomplete run, so any failure keeps the last complete snapshot. Only GET
// requests are ever sent to Trakt.

import { randomUUID } from "node:crypto";
import { normalizeTrakt, watchedShowIds, type HistoryRow, type RatingRow, type ShowSeasons, type TraktPages, type TraktSeason, type WatchlistRow } from "@/domain/trakt";
import type { ScreenUnit } from "@/domain/media";
import { sha256 } from "./crypto";
import { db, type Queryable } from "./db";
import { promoteMedia } from "./library";
import { fetchTraktPage, fetchTraktSeasons, TraktApiError } from "./trakt";
import { TraktReconnectError, TraktUnauthorized, withTraktToken } from "./trakt-auth";
import { artworkAllowed } from "./trakt-images";

const MAX_ATTEMPTS = 6;
/** Safety cap per list phase (100 rows a page), in case pagination never ends. */
export const MAX_PAGES = 500;

/** Paginated list phases, in order, then `show_seasons`. */
export const LIST_PHASES = [
  ["history_movies", "/users/me/history/movies"],
  ["history_episodes", "/users/me/history/episodes"],
  ["ratings", "/users/me/ratings"],
  ["watchlist_movies", "/sync/watchlist/movies/rank/asc"],
  ["watchlist_shows", "/sync/watchlist/shows/rank/asc"],
  ["watchlist_seasons", "/sync/watchlist/seasons/rank/asc"],
  ["watchlist_episodes", "/sync/watchlist/episodes/rank/asc"],
] as const;
const PATHS = new Map<string, string>(LIST_PHASES);
const SEASONS = "show_seasons";
const UNITS: ScreenUnit[] = ["movie", "show", "season", "episode"];

export type TraktRun = {
  id: string;
  phase: string;
  page: number;
  page_count: number | null;
  page_digest: string | null;
  show_ids: number[];
  show_index: number;
  version: number;
  fetched: number;
  retry_at: string | null;
  attempts: number;
  error: string | null;
  finished_at: string | null;
};

/** Same shape as the Hardcover `/api/sync` status. */
export type TraktSyncStatus = { run: Pick<TraktRun, "id" | "phase" | "fetched" | "retry_at" | "error"> | null; done: boolean; lastSyncedAt: string | null };

const ACTIVE = "phase NOT IN ('done', 'failed')";

/** The owner's Trakt link: connected (not disconnected), grant lost, last complete sync. Null when never linked. */
export async function traktConnection(owner: string, q: Queryable = db()): Promise<{ connected: boolean; lost: boolean; lastSyncedAt: string | null } | null> {
  const { rows } = await q.query<{ connected: boolean; grant_lost: boolean; last_synced_at: string | null }>(
    "SELECT disconnected_at IS NULL AS connected, grant_lost, last_synced_at FROM trakt_connections WHERE account_id = $1",
    [owner],
  );
  return rows[0] ? { connected: rows[0].connected, lost: rows[0].grant_lost, lastSyncedAt: rows[0].last_synced_at } : null;
}

async function activeRun(owner: string, q: Queryable = db()): Promise<TraktRun | null> {
  const { rows } = await q.query<TraktRun>(`SELECT * FROM trakt_runs WHERE account_id = $1 AND ${ACTIVE}`, [owner]);
  return rows[0] ? { ...rows[0], show_ids: (rows[0].show_ids ?? []).map(Number) } : null;
}

async function status(owner: string, run: TraktRun | null): Promise<TraktSyncStatus> {
  const conn = await traktConnection(owner);
  const shown = run ?? (await db().query<TraktRun>("SELECT * FROM trakt_runs WHERE account_id = $1 ORDER BY started_at DESC LIMIT 1", [owner])).rows[0] ?? null;
  return {
    run: shown ? { id: shown.id, phase: shown.phase, fetched: shown.fetched, retry_at: shown.retry_at, error: shown.error } : null,
    done: !run,
    lastSyncedAt: conn?.lastSyncedAt ?? null,
  };
}

export async function traktSyncStatus(owner: string): Promise<TraktSyncStatus> {
  return status(owner, await activeRun(owner));
}

/** Start a full Trakt reconciliation unless one is running. Abandoned runs (48h) are failed and purged. */
export async function startTraktSync(owner: string): Promise<TraktSyncStatus> {
  await db().query(`UPDATE trakt_runs SET phase = 'failed', error = 'abandoned', version = version + 1, finished_at = now() WHERE account_id = $1 AND ${ACTIVE} AND updated_at < now() - interval '48 hours'`, [owner]);
  await db().query("DELETE FROM trakt_stage WHERE run_id IN (SELECT id FROM trakt_runs WHERE account_id = $1 AND phase IN ('failed', 'done'))", [owner]);
  const existing = await activeRun(owner);
  if (existing) return status(owner, existing);
  try {
    await db().query("INSERT INTO trakt_runs(id, account_id, phase) VALUES ($1, $2, $3)", [randomUUID(), owner, LIST_PHASES[0][0]]);
  } catch {
    /* lost a race with another tab: the unique index keeps one run */
  }
  return status(owner, await activeRun(owner));
}

/** Stop any active run (disconnect, lost grant). The version bump makes an in-flight page a no-op. */
export async function cancelTraktRuns(owner: string, reason: string, q: Queryable = db()): Promise<void> {
  await q.query(`UPDATE trakt_runs SET phase = 'failed', error = $2, version = version + 1, finished_at = now(), updated_at = now() WHERE account_id = $1 AND ${ACTIVE}`, [owner, reason]);
}

const backoff = (attempts: number) => Math.min(300, 2 ** attempts) * (0.75 + Math.random() * 0.5);

function nextPhase(phase: string): Next {
  const i = LIST_PHASES.findIndex(([p]) => p === phase);
  if (i >= 0 && i < LIST_PHASES.length - 1) return { phase: LIST_PHASES[i + 1][0] };
  return { phase: SEASONS, collectShows: true };
}

/**
 * Process one provider page of the active run. Safe to call concurrently or to retry: staged pages are
 * upserts and the run only advances by compare-and-swap on `version`.
 */
export async function traktSyncPage(owner: string): Promise<TraktSyncStatus> {
  const run = await activeRun(owner);
  if (!run) return status(owner, null);
  if (run.retry_at && Date.parse(run.retry_at) > Date.now()) return status(owner, run);
  try {
    await withTraktToken(owner, async (token) => {
      if (run.phase === SEASONS) {
        const showId = run.show_ids[run.show_index];
        if (showId == null) return advance(owner, run, null, { promote: true });
        const seasons = await fetchTraktSeasons<TraktSeason>(token, showId);
        const last = run.show_index + 1 >= run.show_ids.length;
        const staged: Staged = { page: run.show_index, payload: { showId, seasons } satisfies ShowSeasons, count: 0 };
        return advance(owner, run, staged, last ? { promote: true } : { showIndex: run.show_index + 1 });
      }
      const path = PATHS.get(run.phase);
      if (!path) throw new TraktApiError("rejected", "Unknown sync phase");
      const r = await fetchTraktPage(token, path, run.page);
      // An empty page ends the list, with or without pagination headers.
      if (!r.rows.length) return advance(owner, run, null, nextPhase(run.phase));
      // A page identical to the previous one means Trakt is ignoring `page`: stop rather than loop.
      const digest = sha256(JSON.stringify(r.rows));
      if (run.page > 1 && digest === run.page_digest) return advance(owner, run, null, nextPhase(run.phase));
      const pageCount = r.pageCount ?? run.page_count;
      const last = (pageCount != null && run.page >= pageCount) || run.page >= MAX_PAGES;
      const staged: Staged = { page: run.page, payload: r.rows, count: r.rows.length };
      return advance(owner, run, staged, last ? nextPhase(run.phase) : { page: run.page + 1, pageCount: r.pageCount, digest });
    });
  } catch (e) {
    if (e instanceof TraktUnauthorized || e instanceof TraktReconnectError) {
      // Rejected even after one refresh (or the grant is gone): only Trakt needs reconnecting.
      if (e instanceof TraktUnauthorized) {
        await db().query("UPDATE trakt_connections SET grant_lost = true, grant_sealed = NULL, refresh_claim = NULL WHERE account_id = $1", [owner]);
      }
      await cancelTraktRuns(owner, "reconnect");
      throw e instanceof TraktReconnectError ? e : new TraktReconnectError();
    }
    if (e instanceof TraktApiError) {
      const attempts = run.attempts + 1;
      const retryable = e.kind === "rate_limited" || e.kind === "transient" || e.kind === "invalid";
      if (!retryable || attempts >= MAX_ATTEMPTS) {
        // Compare-and-swap: a stale failure must not fail a run another call advanced.
        await db().query(`UPDATE trakt_runs SET phase = 'failed', error = $2, attempts = $3, version = version + 1, finished_at = now(), updated_at = now() WHERE id = $1 AND version = $4 AND ${ACTIVE}`, [
          run.id,
          e.message,
          attempts,
          run.version,
        ]);
      } else {
        const delay = e.kind === "rate_limited" ? e.retryAfter ?? 30 : backoff(attempts);
        await db().query(`UPDATE trakt_runs SET retry_at = now() + ($2 || ' seconds')::interval, attempts = $3, error = $4, updated_at = now() WHERE id = $1 AND version = $5 AND ${ACTIVE}`, [
          run.id,
          String(Math.max(1, Math.ceil(delay))),
          attempts,
          e.message,
          run.version,
        ]);
      }
      return status(owner, await activeRun(owner));
    }
    if (e instanceof PromoteError) {
      await db().query(`UPDATE trakt_runs SET phase = 'failed', error = $2, version = version + 1, finished_at = now(), updated_at = now() WHERE id = $1 AND version = $3 AND ${ACTIVE}`, [
        run.id,
        e.message,
        run.version,
      ]);
      return status(owner, await activeRun(owner));
    }
    throw e;
  }
  return status(owner, await activeRun(owner));
}

type Staged = { page: number; payload: unknown; count: number };

/** Promotion rejected the snapshot (rolled back): fail the run rather than retry it forever. */
class PromoteError extends Error {
  constructor() {
    super("Trakt returned data SwipeSort couldn't read");
  }
}
type Next = { phase?: string; page?: number; pageCount?: number | null; digest?: string | null; showIndex?: number; collectShows?: boolean; promote?: boolean };

async function advance(owner: string, run: TraktRun, staged: Staged | null, next: Next): Promise<void> {
  await db().transaction(async (tx) => {
    const cur = await tx.query<{ version: number; phase: string }>("SELECT version, phase FROM trakt_runs WHERE id = $1 FOR UPDATE", [run.id]);
    // A concurrent call already handled this page, or the run was cancelled meanwhile.
    if (cur.rows[0]?.version !== run.version || cur.rows[0].phase !== run.phase) return;
    if (staged) {
      await tx.query(
        "INSERT INTO trakt_stage(run_id, account_id, phase, page, payload) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (run_id, phase, page) DO UPDATE SET payload = EXCLUDED.payload, fetched_at = now()",
        [run.id, owner, run.phase, staged.page, JSON.stringify(staged.payload)],
      );
    }
    const fetched = run.fetched + (staged?.count ?? 0);
    let promote = !!next.promote;
    let showIds = run.show_ids;
    if (next.collectShows) {
      const { rows } = await tx.query<{ payload: HistoryRow[] }>("SELECT payload FROM trakt_stage WHERE run_id = $1 AND phase = 'history_episodes' ORDER BY page", [run.id]);
      showIds = watchedShowIds(rows.flatMap((r) => (Array.isArray(r.payload) ? r.payload : [])));
      if (!showIds.length) promote = true;
    }
    if (promote) {
      try {
        await promoteRun(tx, owner, run.id);
      } catch {
        throw new PromoteError();
      }
      await tx.query("UPDATE trakt_runs SET phase = 'done', version = version + 1, fetched = $2, finished_at = now(), updated_at = now(), retry_at = NULL, error = NULL, attempts = 0 WHERE id = $1", [
        run.id,
        fetched,
      ]);
      await tx.query("UPDATE trakt_connections SET last_synced_at = now() WHERE account_id = $1", [owner]);
      await tx.query("DELETE FROM trakt_stage WHERE run_id = $1", [run.id]);
      return;
    }
    const phaseChange = next.phase != null && next.phase !== run.phase;
    await tx.query(
      `UPDATE trakt_runs SET phase = $2, page = $3, page_count = $4, page_digest = $5, show_ids = $6, show_index = $7,
         version = version + 1, fetched = $8, attempts = 0, retry_at = NULL, error = NULL, updated_at = now() WHERE id = $1`,
      [
        run.id,
        next.phase ?? run.phase,
        phaseChange ? 1 : next.page ?? run.page,
        phaseChange ? null : next.pageCount ?? run.page_count,
        phaseChange ? null : next.digest ?? run.page_digest,
        showIds,
        phaseChange ? 0 : next.showIndex ?? run.show_index,
        fetched,
      ],
    );
  });
}

/** Normalize the completed run's staged pages and replace all four Trakt units atomically. */
async function promoteRun(tx: Queryable, owner: string, runId: string): Promise<void> {
  const { rows } = await tx.query<{ phase: string; payload: unknown }>("SELECT phase, payload FROM trakt_stage WHERE run_id = $1 ORDER BY phase, page", [runId]);
  const pages: TraktPages = { historyMovies: [], historyEpisodes: [], ratings: [], watchlist: [], showSeasons: [] };
  for (const { phase, payload } of rows) {
    if (phase === SEASONS) {
      if (payload && typeof payload === "object") pages.showSeasons.push(payload as ShowSeasons);
      continue;
    }
    const list = Array.isArray(payload) ? payload : [];
    if (phase === "history_movies") pages.historyMovies.push(...(list as HistoryRow[]));
    else if (phase === "history_episodes") pages.historyEpisodes.push(...(list as HistoryRow[]));
    else if (phase === "ratings") pages.ratings.push(...(list as RatingRow[]));
    else if (phase.startsWith("watchlist_")) pages.watchlist.push(...(list as WatchlistRow[]));
  }
  const snapshot = normalizeTrakt(pages, { imageAllowed: (url) => artworkAllowed(url) });
  for (const unit of UNITS) await promoteMedia(tx, owner, "trakt", unit, snapshot[unit]);
}
