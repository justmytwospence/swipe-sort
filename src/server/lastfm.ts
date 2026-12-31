import "server-only";
// Last.fm: connecting by username, and a resumable sync of one page of plays per request (the pattern of
// `trakt-sync.ts`), within the limits of its terms. Off unless LASTFM_API_KEY is set.
//
// A run reads windows of time from the oldest to a bound fixed when it starts, and adds each page to the
// account's totals in the transaction that moves the cursor, so a page counts once however often it is
// asked for. Finished windows keep what they counted: a run that fails is picked up by the next one. The
// library is only replaced when a run completes.
//
// The plays themselves are kept only for the window being read and the day before it, and for at most
// KEEP_DAYS after the last sync (`dropOldPlays`).

import { randomUUID } from "node:crypto";
import { LASTFM_USERNAME, musicMedia, playIdentity, readScrobble, tally, type Scrobble, type Tally } from "@/domain/music";
import { sources } from "@/domain/registry-data";
import { getConfig, USER_AGENT } from "./config";
import { sha256 } from "./crypto";
import { db, type Queryable } from "./db";
import { HttpError, notFound } from "./http";
import { promoteMedia } from "./library";
import { retryAfterSeconds } from "./trakt";
import { backoff, MAX_ATTEMPTS, type TraktSyncStatus } from "./trakt-sync";

const PAGE_LIMIT = 200;
const DAY = 86_400;
/** A window is short enough to read again when its pages move, and long enough that quiet years pass quickly. */
export const WINDOW = 180 * DAY;
/** Hardly anything is older than this (Last.fm began in 2002, and some devices had their clocks wrong): one window. */
const EARLY = Date.UTC(2005, 0, 1) / 1000;
/** A refresh starts this far back, because a device that was offline sends its plays late. */
const OVERLAP = DAY;
/** How often a window may start over because Last.fm changed what is in it. */
const MAX_RESTARTS = 5;
const TIMEOUT_MS = 20_000;

/** Last.fm's terms: two requests a second over any five minutes, and this many a month, for the whole server. */
export const RECENT_REQUESTS = 600;
export const MONTH_REQUESTS = 50_000;
/** Ten seconds over five minutes, as a request may leave a moment after it was counted. */
const RECENT = 310;
const BUCKET = 10;
/** Their limit on stored data, for everyone together: plays, totals and library rows. */
export const MAX_STORED_BYTES = 50 * 1024 * 1024;
/** More than a page adds: with less than this left, asking for one would be a waste. */
const PAGE_BYTES = 1024 * 1024;
const KEEP_DAYS = 7;
const STORED_LOCK = 726_100_432;

// ---------------------------------------------------------------------------
// Last.fm's API
// ---------------------------------------------------------------------------

export type RecentTracks = { tracks: unknown[]; page: number; totalPages: number; total: number };
/** What the sync needs from Last.fm. Plays come newest first; whether `from` and `to` are included is left open. */
export interface LastfmTransport {
  recentTracks(username: string, q: { from: number; to: number; page: number; limit: number }): Promise<RecentTracks>;
}

export class LastfmError extends Error {
  constructor(
    /** `waiting` is our own limit: nothing was sent, so it isn't a failed try. */
    public kind: "rate_limited" | "transient" | "invalid" | "rejected" | "waiting",
    message: string,
    public retryAfter?: number,
  ) {
    super(message);
  }
}

/** Last.fm's own error numbers, sent with any HTTP status. */
function failure(code: number, status: number, retryAfter: number | undefined): LastfmError {
  if (code === 29 || status === 429) return new LastfmError("rate_limited", "Last.fm asked us to slow down", retryAfter ?? 30);
  if ([8, 11, 16].includes(code) || status >= 500 || status === 408) return new LastfmError("transient", `Last.fm returned ${status}`);
  if (code === 6) return new LastfmError("rejected", "Last.fm doesn't know that username");
  if (code === 17) return new LastfmError("rejected", "That Last.fm account keeps its listening private");
  return new LastfmError("rejected", `Last.fm refused the request (${code || status})`);
}

/** Count a request before it is sent, or throw how long to wait when that would pass a limit. */
async function reserveRequest(): Promise<void> {
  await db().transaction(async (tx) => {
    // One at a time, so that no two callers take the last request.
    await tx.query("LOCK TABLE lastfm_usage IN EXCLUSIVE MODE");
    const now = Date.now() / 1000;
    const date = new Date(now * 1000);
    const [month, reset] = [0, 1].map((n) => Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + n) / 1000);
    await tx.query("DELETE FROM lastfm_usage WHERE period = 'recent' AND start <= $1", [Math.floor(now) - RECENT - BUCKET]);
    const { rows } = await tx.query<{ period: string; start: number; requests: number }>("SELECT period, start, requests FROM lastfm_usage WHERE period = 'recent' OR start = $1 ORDER BY start", [month]);
    const recent = rows.filter((r) => r.period === "recent");
    if ((rows.find((r) => r.period === "month")?.requests ?? 0) >= MONTH_REQUESTS) {
      const day = new Date(reset * 1000).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
      throw new LastfmError("waiting", `SwipeSort has made all the requests Last.fm allows it this month. They reset on ${day} (UTC); open SwipeSort then and the import goes on`, reset - now);
    }
    if (recent.reduce((n, r) => n + r.requests, 0) >= RECENT_REQUESTS) throw new LastfmError("waiting", "Waiting for a turn to ask Last.fm", Number(recent[0].start) + RECENT + BUCKET - now);
    await tx.query("INSERT INTO lastfm_usage AS u (period, start, requests) VALUES ('month', $1, 1), ('recent', $2, 1) ON CONFLICT (period, start) DO UPDATE SET requests = u.requests + 1", [month, Math.floor(now / BUCKET) * BUCKET]);
  });
}

/** The real service. There is none on a server that may not use it: nothing else here can reach the network. */
export function httpTransport(): LastfmTransport {
  const { lastfm } = getConfig();
  if (!lastfm) throw notFound();
  return {
    async recentTracks(user, q) {
      const query = new URLSearchParams({ method: "user.getrecenttracks", format: "json", api_key: lastfm.apiKey, user, from: String(q.from), to: String(q.to), page: String(q.page), limit: String(q.limit) });
      await reserveRequest();
      let res: Response;
      try {
        res = await fetch(`https://ws.audioscrobbler.com/2.0/?${query}`, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
      } catch {
        throw new LastfmError("transient", "Last.fm could not be reached");
      }
      const body = (await res.json().catch(() => null)) as { error?: unknown; recenttracks?: { track?: unknown; "@attr"?: Record<string, unknown> } } | null;
      if (!res.ok || body?.error) throw failure(Number(body?.error) || 0, res.status, retryAfterSeconds(res.headers.get("retry-after")));
      const { track, "@attr": attr } = body?.recenttracks ?? {};
      const [page, totalPages, total] = [attr?.page, attr?.totalPages, attr?.total].map((v) => (v == null || v === "" ? NaN : Number(v)));
      if (![page, totalPages, total].every(Number.isSafeInteger)) throw new LastfmError("invalid", "Last.fm returned an unexpected response");
      // A single play comes as an object rather than a list of one.
      return { tracks: Array.isArray(track) ? track : track ? [track] : [], page, totalPages, total };
    },
  };
}

// ---------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------

type Connection = { username: string; connected: boolean; lastSyncedAt: string | null };

export async function lastfmConnection(owner: string, q: Queryable = db()): Promise<Connection | null> {
  const { rows } = await q.query<{ username: string; connected: boolean; last_synced_at: string | null }>(
    "SELECT username, disconnected_at IS NULL AS connected, last_synced_at FROM music_connections WHERE account_id = $1",
    [owner],
  );
  return rows[0] ? { username: rows[0].username, connected: rows[0].connected, lastSyncedAt: rows[0].last_synced_at } : null;
}

const ACTIVE = "phase NOT IN ('done', 'failed')";

/** Every write starts here, so connecting, disconnecting and a page in flight take turns. */
const lock = (tx: Queryable, owner: string) => tx.query<{ synced_to: number | null; connected: boolean }>("SELECT synced_to, disconnected_at IS NULL AS connected FROM music_connections WHERE account_id = $1 FOR UPDATE", [owner]);

/** Stop the run and forget the plays and totals. What was already put in the library stays. */
async function forget(tx: Queryable, owner: string): Promise<void> {
  await tx.query(`UPDATE music_runs SET phase = 'failed', error = 'disconnected', version = version + 1, finished_at = now(), updated_at = now() WHERE account_id = $1 AND ${ACTIVE}`, [owner]);
  await tx.query("DELETE FROM music_plays WHERE account_id = $1", [owner]);
  await tx.query("DELETE FROM music_totals WHERE account_id = $1", [owner]);
}

/** Follow a public username. It proves nothing about who is asking, so it is never a way to sign in. */
export async function connectLastfm(owner: string, input: string): Promise<void> {
  if (!getConfig().lastfm) throw notFound();
  const username = input.trim();
  if (!LASTFM_USERNAME.test(username)) throw new HttpError(422, "invalid_username", "Enter a Last.fm username: 2 to 15 letters, digits, - or _.");
  await db().transaction(async (tx) => {
    await lock(tx, owner);
    const now = await lastfmConnection(owner, tx);
    if (now?.connected && now.username.toLowerCase() === username.toLowerCase()) return;
    // Always from the start: the totals may be another person's, and went when it was disconnected anyway.
    await forget(tx, owner);
    await tx.query(
      `INSERT INTO music_connections(account_id, username) VALUES ($1, $2)
       ON CONFLICT (account_id) DO UPDATE SET username = EXCLUDED.username, synced_to = NULL, last_synced_at = NULL, disconnected_at = NULL`,
      [owner, username],
    );
  });
}

/** Stop syncing. Piles, their items and decisions stay. */
export async function disconnectLastfm(owner: string): Promise<void> {
  await db().transaction(async (tx) => {
    await lock(tx, owner);
    await forget(tx, owner);
    await tx.query("UPDATE music_connections SET disconnected_at = COALESCE(disconnected_at, now()), synced_to = NULL WHERE account_id = $1", [owner]);
  });
}

// ---------------------------------------------------------------------------
// What is kept
// ---------------------------------------------------------------------------

/** What is stored of Last.fm's data, for every account. */
export async function storedBytes(q: Queryable = db()): Promise<number> {
  const { rows } = await q.query<{ bytes: number }>(
    `SELECT ((SELECT COALESCE(sum(pg_column_size(p.*)), 0) FROM music_plays p) + (SELECT COALESCE(sum(pg_column_size(t.*)), 0) FROM music_totals t)
       + (SELECT COALESCE(sum(pg_column_size(m.*)), 0) FROM media_items m WHERE source = 'lastfm'))::float8 AS bytes`,
  );
  return rows[0].bytes;
}

const full = () => new LastfmError("rejected", "SwipeSort already keeps as much Last.fm data as its terms allow (50 MB for everyone together), so it can't import more for now. Your piles and library are unchanged");

/** Take back what a transaction wrote if that is over the limit. The next one to ask waits until it is decided. */
async function checkStored(tx: Queryable): Promise<void> {
  await tx.query("SELECT pg_advisory_xact_lock($1)", [STORED_LOCK]);
  if ((await storedBytes(tx)) > MAX_STORED_BYTES) throw full();
}

/**
 * Forget the plays of accounts that haven't synced for KEEP_DAYS. A refresh needs them to tell what it has
 * counted from what was sent late, so they are taken out of the totals too and the next one counts that
 * stretch again. Run whenever anyone starts a sync.
 */
export async function dropOldPlays(): Promise<void> {
  const old = `SELECT DISTINCT p.account_id FROM music_plays p WHERE NOT EXISTS (SELECT 1 FROM music_runs r WHERE r.account_id = p.account_id AND r.updated_at > now() - interval '${KEEP_DAYS} days')`;
  for (const { account_id: owner } of (await db().query<{ account_id: string }>(old)).rows) {
    await db().transaction(async (tx) => {
      const { rows } = await lock(tx, owner);
      if (!rows[0] || !(await tx.query(`${old} AND p.account_id = $1`, [owner])).rows.length) return;
      await tx.query(
        `UPDATE music_totals t SET plays = t.plays - p.n FROM (SELECT id, count(*)::int AS n FROM music_plays, unnest(totals) AS id WHERE account_id = $1 GROUP BY id) p
         WHERE t.account_id = $1 AND t.id = p.id`,
        [owner],
      );
      await tx.query("DELETE FROM music_totals WHERE account_id = $1 AND plays <= 0", [owner]);
      const gone = (await tx.query<{ counted: number }>("DELETE FROM music_plays WHERE account_id = $1 RETURNING counted", [owner])).rows.reduce((n, r) => n + r.counted, 0);
      // A run that was waiting reads its window again, from where a new one would start.
      const from = startOf(rows[0].synced_to);
      await tx.query(
        `UPDATE music_runs SET phase = 'plays', window_from = $2, window_to = LEAST($3, upto), page = 1, total = NULL, restarts = 0, fetched = GREATEST(0, fetched - $4), version = version + 1
         WHERE account_id = $1 AND ${ACTIVE}`,
        [owner, from, windowEnd(from, Infinity), gone],
      );
    });
  }
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

type Run = {
  id: string;
  phase: "plays" | "library" | "done" | "failed";
  upto: number;
  window_from: number;
  window_to: number;
  page: number;
  total: number | null;
  restarts: number;
  version: number;
  fetched: number;
  retry_at: string | null;
  attempts: number;
  error: string | null;
};

async function activeRun(owner: string): Promise<Run | null> {
  const { rows } = await db().query<Run>(`SELECT * FROM music_runs WHERE account_id = $1 AND ${ACTIVE}`, [owner]);
  return rows[0] ? { ...rows[0], upto: Number(rows[0].upto), window_from: Number(rows[0].window_from), window_to: Number(rows[0].window_to) } : null;
}

export async function lastfmSyncStatus(owner: string): Promise<TraktSyncStatus> {
  const active = await activeRun(owner);
  const shown = active ?? (await db().query<Run>("SELECT * FROM music_runs WHERE account_id = $1 ORDER BY started_at DESC LIMIT 1", [owner])).rows[0] ?? null;
  return {
    run: shown ? { id: shown.id, phase: shown.phase, fetched: shown.fetched, retry_at: shown.retry_at, error: shown.error } : null,
    done: !active,
    lastSyncedAt: (await lastfmConnection(owner))?.lastSyncedAt ?? null,
  };
}

const windowEnd = (from: number, upto: number) => Math.min(from < EARLY ? EARLY : from + WINDOW, upto);
/** Where a run starts after everything before `synced` was read. */
const startOf = (synced: number | null) => Math.max(0, Number(synced ?? 0) - OVERLAP);

/** Start reading from where the last complete window ended, less the overlap, unless a run is going. */
export async function startLastfmSync(owner: string, now = Date.now()): Promise<void> {
  await dropOldPlays();
  await db().transaction(async (tx) => {
    const { rows } = await lock(tx, owner);
    if (!rows[0]?.connected || (await tx.query(`SELECT 1 FROM music_runs WHERE account_id = $1 AND ${ACTIVE}`, [owner])).rows.length) return;
    // Never before what was read already, even if this server's clock is behind the last one's.
    const upto = Math.max(Math.floor(now / 1000), Number(rows[0].synced_to ?? 0));
    const from = startOf(rows[0].synced_to);
    await tx.query("DELETE FROM music_runs WHERE account_id = $1", [owner]);
    await tx.query("UPDATE music_plays SET seen = 0 WHERE account_id = $1", [owner]);
    await tx.query("INSERT INTO music_runs(id, account_id, upto, window_from, window_to) VALUES ($1, $2, $3, $4, $5)", [randomUUID(), owner, upto, from, windowEnd(from, upto)]);
  });
}

/** The snapshot couldn't be put in the library (rolled back): fail the run rather than retry it forever. */
class PromoteError extends Error {}

/**
 * One step of the active run: a page of plays, or at the end the library. Safe to repeat and to call at
 * the same time as another: only the call that finds the run as it read it changes anything.
 */
export async function syncStep(owner: string, transport: LastfmTransport): Promise<TraktSyncStatus> {
  const run = await activeRun(owner);
  if (!run || (run.retry_at && Date.parse(run.retry_at) > Date.now())) return lastfmSyncStatus(owner);
  try {
    if (run.phase === "library") await finish(owner, run);
    else {
      const connection = await lastfmConnection(owner);
      if (!connection?.connected) return lastfmSyncStatus(owner);
      if ((await storedBytes()) + PAGE_BYTES > MAX_STORED_BYTES) throw full();
      // One second wider than the window: `applyPage` drops what falls outside, however Last.fm reads the bounds.
      const page = await transport.recentTracks(connection.username, { from: Math.max(0, run.window_from - 1), to: run.window_to, page: run.page, limit: PAGE_LIMIT });
      await applyPage(owner, run, page);
    }
  } catch (e) {
    if (!(e instanceof LastfmError || e instanceof PromoteError)) throw e;
    const waiting = e instanceof LastfmError && e.kind === "waiting";
    const attempts = run.attempts + (waiting ? 0 : 1);
    const retry = e instanceof LastfmError && e.kind !== "rejected" && (waiting || attempts < MAX_ATTEMPTS);
    const delay = !retry ? null : waiting || e.kind === "rate_limited" ? (e.retryAfter ?? 30) : backoff(attempts);
    // Compare-and-swap: a stale failure must not touch a run another call advanced.
    await db().query(
      `UPDATE music_runs SET attempts = $3, error = $4, updated_at = now(), retry_at = now() + ($5::text || ' seconds')::interval,
         phase = CASE WHEN $5::text IS NULL THEN 'failed' ELSE phase END, finished_at = CASE WHEN $5::text IS NULL THEN now() END
       WHERE id = $1 AND version = $2 AND ${ACTIVE}`,
      [run.id, run.version, attempts, e.message, delay == null ? null : String(Math.max(1, Math.ceil(delay)))],
    );
  }
  return lastfmSyncStatus(owner);
}

/** Whether the run is still as it was read, now that nothing else can change it. */
async function current(tx: Queryable, owner: string, run: Run): Promise<boolean> {
  await lock(tx, owner);
  const { rows } = await tx.query<{ version: number; phase: string }>("SELECT version, phase FROM music_runs WHERE id = $1 FOR UPDATE", [run.id]);
  return rows[0]?.version === run.version && rows[0].phase === run.phase;
}

async function applyPage(owner: string, run: Run, r: RecentTracks): Promise<void> {
  // Neither may pass for the end of the window: the plays that are missing would never be asked for again.
  if (r.page !== run.page || (!r.tracks.length && r.total > 0 && run.page <= r.totalPages)) throw new LastfmError("invalid", "Last.fm returned another page than the one asked for");
  await db().transaction(async (tx) => {
    if (!(await current(tx, owner, run))) return;
    const next = { phase: run.phase, from: run.window_from, to: run.window_to, page: run.page + 1, total: r.total as number | null, restarts: run.restarts, fetched: run.fetched };
    if (run.total != null && run.total !== r.total) {
      // A late play moved the later pages along, so this one repeats plays or skips them. Read the window
      // again: what it has counted stays counted.
      if (run.restarts >= MAX_RESTARTS) throw new LastfmError("rejected", "Your Last.fm history kept changing while it was read. Try again later");
      await tx.query("UPDATE music_plays SET seen = 0 WHERE account_id = $1", [owner]);
      Object.assign(next, { page: 1, total: null, restarts: run.restarts + 1 });
    } else {
      const plays = r.tracks.map(readScrobble).filter((s): s is Scrobble => !!s && s.at >= run.window_from && s.at < run.window_to);
      next.fetched += await count(tx, owner, plays);
      if (run.page >= r.totalPages) {
        // The last day stays, for the next run to compare late plays with.
        await tx.query("DELETE FROM music_plays WHERE account_id = $1 AND at < $2", [owner, run.window_to - OVERLAP]);
        await tx.query("UPDATE music_connections SET synced_to = $2 WHERE account_id = $1", [owner, run.window_to]);
        Object.assign(next, { from: run.window_to, to: windowEnd(run.window_to, run.upto), page: 1, total: null, restarts: 0, phase: run.window_to >= run.upto ? "library" : run.phase });
      }
    }
    await tx.query(
      `UPDATE music_runs SET phase = $2, window_from = $3, window_to = $4, page = $5, total = $6, restarts = $7, fetched = $8,
         version = version + 1, attempts = 0, retry_at = NULL, error = NULL, updated_at = now() WHERE id = $1`,
      [run.id, next.phase, next.from, next.to, next.page, next.total, next.restarts, next.fetched],
    );
    await checkStored(tx);
  });
}

/** Add the plays that go past what has been counted for their time and track. Returns how many did. */
async function count(tx: Queryable, owner: string, plays: Scrobble[]): Promise<number> {
  if (!plays.length) return 0;
  const keyed = plays.map((play) => ({ play, at: play.at, track: sha256(playIdentity(play)) }));
  const id = (p: { at: number; track: string }) => `${p.at}:${p.track}`;
  const { rows } = await tx.query<{ at: number; track: string; counted: number; seen: number }>(
    "SELECT at, track, counted, seen FROM music_plays WHERE account_id = $1 AND (at, track) IN (SELECT * FROM unnest($2::bigint[], $3::text[]))",
    [owner, keyed.map((k) => k.at), keyed.map((k) => k.track)],
  );
  const ledger = new Map(rows.map((r) => [id(r), { ...r, at: Number(r.at), added: [] as Scrobble[] }]));
  const fresh: Scrobble[] = [];
  for (const { play, at, track } of keyed) {
    const entry = ledger.get(id({ at, track })) ?? { at, track, counted: 0, seen: 0, added: [] };
    ledger.set(id(entry), entry);
    if (++entry.seen <= entry.counted) continue;
    entry.counted++;
    fresh.push(play);
    entry.added.push(play);
  }
  const t = tally(fresh);
  const { rows: totals } = await tx.query<{ id: number; unit: string; key: string }>(
    `INSERT INTO music_totals AS t (account_id, unit, key, mbid, name, artist, artist_id, album, plays, first_played, last_played)
     SELECT $1, * FROM unnest($2::text[], $3::text[], $4::boolean[], $5::text[], $6::text[], $7::bigint[], $8::text[], $9::int[], $10::bigint[], $11::bigint[])
     ON CONFLICT (account_id, unit, key) DO UPDATE SET
       plays = t.plays + EXCLUDED.plays, first_played = LEAST(t.first_played, EXCLUDED.first_played), last_played = GREATEST(t.last_played, EXCLUDED.last_played),
       (name, artist, artist_id, album) = (SELECT EXCLUDED.name, EXCLUDED.artist, EXCLUDED.artist_id, EXCLUDED.album WHERE EXCLUDED.last_played >= t.last_played
         UNION ALL SELECT t.name, t.artist, t.artist_id, t.album WHERE EXCLUDED.last_played < t.last_played)
     RETURNING id, unit, key`,
    [owner, t.map((x) => x.unit), t.map((x) => sha256(x.key)), t.map((x) => x.mbid), t.map((x) => x.name), t.map((x) => x.artist), t.map((x) => x.artistId), t.map((x) => x.album), t.map((x) => x.plays), t.map((x) => x.first), t.map((x) => x.last)],
  );
  const ids = new Map(totals.map((r) => [`${r.unit}:${r.key}`, r.id]));
  const added = (e: { added: Scrobble[] }) => `{${e.added.flatMap((p) => tally([p]).map((x) => ids.get(`${x.unit}:${sha256(x.key)}`)))}}`;
  const entries = [...ledger.values()];
  await tx.query(
    `INSERT INTO music_plays AS p (account_id, at, track, counted, seen, totals)
     SELECT $1, u.at, u.track, u.counted, u.seen, u.totals::bigint[] FROM unnest($2::bigint[], $3::text[], $4::int[], $5::int[], $6::text[]) AS u(at, track, counted, seen, totals)
     ON CONFLICT (account_id, at, track) DO UPDATE SET counted = EXCLUDED.counted, seen = EXCLUDED.seen, totals = p.totals || EXCLUDED.totals`,
    [owner, entries.map((e) => e.at), entries.map((e) => e.track), entries.map((e) => e.counted), entries.map((e) => e.seen), entries.map(added)],
  );
  return fresh.length;
}

/** Make the library from the totals and close the run. */
async function finish(owner: string, run: Run): Promise<void> {
  await db().transaction(async (tx) => {
    if (!(await current(tx, owner, run))) return;
    const { rows } = await tx.query<Tally>(
      "SELECT unit, key, mbid, name, artist, artist_id AS \"artistId\", album, plays, first_played AS first, last_played AS last FROM music_totals WHERE account_id = $1 ORDER BY unit, first_played, key",
      [owner],
    );
    const library = musicMedia(rows.map((r) => ({ ...r, artistId: Number(r.artistId), first: Number(r.first), last: Number(r.last) })));
    try {
      for (const unit of sources.lastfm.units) await promoteMedia(tx, owner, "lastfm", unit, library[unit]);
    } catch {
      throw new PromoteError("Last.fm returned data SwipeSort couldn't read");
    }
    await checkStored(tx);
    await tx.query("UPDATE music_runs SET phase = 'done', version = version + 1, finished_at = now(), updated_at = now(), retry_at = NULL, error = NULL, attempts = 0 WHERE id = $1", [run.id]);
    await tx.query("UPDATE music_connections SET last_synced_at = now() WHERE account_id = $1", [owner]);
  });
}
