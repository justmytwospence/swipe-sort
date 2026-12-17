import "server-only";
// Read-only Trakt API client. Only GET requests are ever sent to the API host; nothing is written to
// watch history, lists or ratings. Sign-in, token refresh and revocation live in `trakt-auth.ts`;
// the aliases below give them the names the sync code and the plan use.

import { getConfig } from "./config";
import { traktAccessToken, traktApiHeaders, traktProvider, TraktUnauthorized } from "./trakt-auth";

export { TraktUnauthorized };

/** Start of PKCE authorization (see `traktProvider.authorizeUrl`). */
export const traktAuthorize = traktProvider.authorizeUrl.bind(traktProvider);
/** Code exchange with the PKCE verifier and registered redirect, no client secret. */
export const exchangeTrakt = traktProvider.exchange.bind(traktProvider);
/** A valid access token for an owner, rotating the single-use refresh token at most once. */
export const refreshTrakt = traktAccessToken;
/** Best-effort revocation of a sealed grant. */
export const revokeTrakt = traktProvider.revoke.bind(traktProvider);

export const TRAKT_PAGE_LIMIT = 100;
const TIMEOUT_MS = 20_000;

/** A failed API call that is not an expired token. */
export class TraktApiError extends Error {
  constructor(
    public kind: "rate_limited" | "transient" | "invalid" | "not_found" | "rejected",
    message: string,
    public retryAfter?: number,
  ) {
    super(message);
  }
}

/** Retry-After as seconds (delta-seconds or an HTTP date); undefined when absent or unreadable. */
export function retryAfterSeconds(v: string | null, now = Date.now()): number | undefined {
  if (!v) return undefined;
  if (/^\d+$/.test(v.trim())) return Number(v.trim());
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.max(0, Math.ceil((t - now) / 1000)) : undefined;
}

const headerInt = (h: Headers, name: string): number | null => {
  const v = h.get(name);
  return v != null && /^\d+$/.test(v.trim()) ? Number(v.trim()) : null;
};

export type TraktPage<T> = { rows: T[]; page: number; pageCount: number | null; itemCount: number | null };

async function traktGet(token: string, pathAndQuery: string): Promise<Response> {
  const cfg = getConfig();
  let res: Response;
  try {
    res = await fetch(`${cfg.traktApi.api}${pathAndQuery}`, {
      method: "GET",
      headers: traktApiHeaders(token, cfg),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new TraktApiError("transient", "Trakt could not be reached");
  }
  if (res.status === 401) throw new TraktUnauthorized("Trakt rejected the access token");
  if (res.status === 429) throw new TraktApiError("rate_limited", "Trakt asked us to slow down", retryAfterSeconds(res.headers.get("retry-after")) ?? 30);
  if (res.status === 404) throw new TraktApiError("not_found", "Trakt returned 404");
  if (res.status >= 500 || res.status === 408) throw new TraktApiError("transient", `Trakt returned ${res.status}`);
  if (!res.ok) throw new TraktApiError("rejected", `Trakt returned ${res.status}`);
  return res;
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    throw new TraktApiError("invalid", "Trakt returned an unreadable response");
  }
}

/**
 * One page of a paginated list endpoint (`extended=full,images`, `page`, `limit=100`). Page counts come
 * from Trakt's pagination headers when it sends them; `pageCount` is null otherwise.
 */
export async function fetchTraktPage<T = unknown>(token: string, path: string, page: number, limit = TRAKT_PAGE_LIMIT): Promise<TraktPage<T>> {
  const query = new URLSearchParams({ extended: "full,images", page: String(page), limit: String(limit) });
  const res = await traktGet(token, `${path}?${query}`);
  const body = await readJson(res);
  if (!Array.isArray(body)) throw new TraktApiError("invalid", "Trakt returned an unexpected response");
  return {
    rows: body as T[],
    page,
    pageCount: headerInt(res.headers, "x-pagination-page-count"),
    itemCount: headerInt(res.headers, "x-pagination-item-count"),
  };
}

/** `/shows/{id}/seasons?extended=full`: per-season aired episode counts. An unknown show yields none. */
export async function fetchTraktSeasons<T = unknown>(token: string, showId: number): Promise<T[]> {
  if (!Number.isSafeInteger(showId) || showId <= 0) return [];
  let res: Response;
  try {
    res = await traktGet(token, `/shows/${showId}/seasons?extended=full`);
  } catch (e) {
    if (e instanceof TraktApiError && e.kind === "not_found") return [];
    throw e;
  }
  const body = await readJson(res);
  if (!Array.isArray(body)) throw new TraktApiError("invalid", "Trakt returned an unexpected response");
  return body as T[];
}
