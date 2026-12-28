import "server-only";
// Trakt sign-in and grants: PKCE authorization (public client, no secret), identity from
// /users/settings, single-flight rotation of single-use refresh tokens, and revocation.
// Library sync lives elsewhere and calls `withTraktToken` / `traktApiHeaders`.

import { randomUUID } from "node:crypto";
import type { OAuthProvider, OAuthTokens } from "./auth";
import { getConfig, traktRedirectUri, USER_AGENT, type Config } from "./config";
import { db } from "./db";
import { seal, unseal } from "./crypto";
import { HttpError } from "./http";
import { sourceSpec } from "@/domain/registry";

type Grant = { access: string; refresh: string | null };

/** Grants are bound to their owner and provider. */
const aad = (accountId: string) => `${accountId}:trakt`;
const sealGrant = (cfg: Config, accountId: string, t: OAuthTokens) => seal(cfg.tokenKey, JSON.stringify({ access: t.access, refresh: t.refresh } satisfies Grant), aad(accountId));
const expiry = (t: OAuthTokens) => new Date(Date.now() + t.expiresIn * 1000).toISOString();

function clientId(cfg: Config): string {
  if (!cfg.trakt) throw new HttpError(503, "unavailable", "Trakt isn't available on this server");
  return cfg.trakt.clientId;
}

/** Headers for api.trakt.tv only (never for auth or image hosts). */
export function traktApiHeaders(token: string | null, cfg: Config = getConfig()): Record<string, string> {
  const h: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "User-Agent": USER_AGENT,
    "trakt-api-key": clientId(cfg),
    "trakt-api-version": "2",
  };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

/** A definitive refusal from Trakt's token endpoint, as opposed to a transport failure. */
export class TraktTokenError extends Error {
  constructor(public kind: "rejected" | "transient", message: string) {
    super(message);
  }
}

/** Thrown by API callers when Trakt answers 401 to an access token; `withTraktToken` refreshes once. */
export class TraktUnauthorized extends Error {}

async function tokenRequest(cfg: Config, payload: Record<string, string>): Promise<OAuthTokens> {
  let res: Response;
  try {
    res = await fetch(cfg.traktApi.token, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": USER_AGENT },
      body: JSON.stringify(payload),
      redirect: "error",
    });
  } catch {
    throw new TraktTokenError("transient", "Trakt could not be reached");
  }
  if (res.status === 400 || res.status === 401 || res.status === 403) throw new TraktTokenError("rejected", "Trakt rejected the grant");
  if (!res.ok) throw new TraktTokenError("transient", `Trakt returned ${res.status}`);
  let t: { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown };
  try {
    t = await res.json();
  } catch {
    throw new TraktTokenError("transient", "Trakt returned an unreadable token response");
  }
  if (typeof t.access_token !== "string" || !t.access_token) throw new TraktTokenError("transient", "Trakt returned no access token");
  return {
    access: t.access_token,
    refresh: typeof t.refresh_token === "string" && t.refresh_token ? t.refresh_token : null,
    expiresIn: typeof t.expires_in === "number" && t.expires_in > 0 ? t.expires_in : 3600,
  };
}

export const traktProvider: OAuthProvider = {
  id: "trakt",
  label: sourceSpec("trakt").label,
  configured: (cfg) => !!cfg.trakt,
  authorizeUrl(cfg, { state, challenge }) {
    const url = new URL(cfg.traktApi.authorize);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId(cfg),
      redirect_uri: traktRedirectUri(cfg),
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
    }).toString();
    return url.toString();
  },
  async exchange(cfg, callback, state, verifier) {
    const code = callback.get("code");
    if (!code || callback.get("state") !== state) throw new TraktTokenError("rejected", "Missing code");
    return tokenRequest(cfg, {
      code,
      client_id: clientId(cfg),
      code_verifier: verifier,
      redirect_uri: traktRedirectUri(cfg),
      grant_type: "authorization_code",
    });
  },
  async identify(cfg, tokens) {
    const res = await fetch(`${cfg.traktApi.api}/users/settings`, { headers: traktApiHeaders(tokens.access, cfg), redirect: "error" });
    if (!res.ok) throw new Error(`Trakt returned ${res.status}`);
    const body = (await res.json()) as { user?: { username?: unknown; ids?: { uuid?: unknown } } };
    const uuid = body.user?.ids?.uuid;
    const username = body.user?.username;
    if (typeof uuid !== "string" || !uuid.trim()) throw new Error("Trakt returned no user id");
    return { subject: uuid.trim(), username: typeof username === "string" && username.trim() ? username.trim().slice(0, 80) : "Trakt user" };
  },
  async owner(q, subject) {
    const { rows } = await q.query<{ account_id: string; disconnected: boolean }>(
      "SELECT account_id, disconnected_at IS NOT NULL AS disconnected FROM trakt_connections WHERE subject = $1",
      [subject],
    );
    return rows[0] ? { accountId: rows[0].account_id, disconnected: rows[0].disconnected } : null;
  },
  async linked(q, accountId) {
    const { rows } = await q.query<{ subject: string; disconnected: boolean }>(
      "SELECT subject, disconnected_at IS NOT NULL AS disconnected FROM trakt_connections WHERE account_id = $1",
      [accountId],
    );
    return rows[0] ?? null;
  },
  async createAccount(q, cfg, accountId, identity, tokens) {
    await q.query("INSERT INTO accounts(id, username) VALUES ($1, $2)", [accountId, identity.username]);
    const { rows } = await q.query(
      `INSERT INTO trakt_connections(account_id, subject, username, grant_sealed, access_expires_at)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (subject) DO NOTHING RETURNING account_id`,
      [accountId, identity.subject, identity.username, sealGrant(cfg, accountId, tokens), expiry(tokens)],
    );
    return rows.length === 1;
  },
  async connect(q, cfg, accountId, identity, tokens) {
    await q.query(
      `INSERT INTO trakt_connections(account_id, subject, username, grant_sealed, access_expires_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (account_id) DO UPDATE SET username = EXCLUDED.username, grant_sealed = EXCLUDED.grant_sealed,
         access_expires_at = EXCLUDED.access_expires_at, grant_lost = false, refresh_claim = NULL, disconnected_at = NULL
       WHERE trakt_connections.subject = EXCLUDED.subject`,
      [accountId, identity.subject, identity.username, sealGrant(cfg, accountId, tokens), expiry(tokens)],
    );
  },
  async disconnect(q, accountId) {
    const { rows } = await q.query<{ grant_sealed: string | null }>("SELECT grant_sealed FROM trakt_connections WHERE account_id = $1", [accountId]);
    await q.query("UPDATE trakt_connections SET disconnected_at = now(), grant_sealed = NULL, grant_lost = false, refresh_claim = NULL WHERE account_id = $1", [accountId]);
    return rows[0]?.grant_sealed ?? null;
  },
  async revoke(cfg, accountId, sealed) {
    if (!cfg.trakt) return;
    try {
      const grant = JSON.parse(unseal(cfg.tokenKey, sealed, aad(accountId))) as Grant;
      await fetch(cfg.traktApi.revoke, {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
        body: JSON.stringify({ token: grant.access, client_id: cfg.trakt.clientId }),
        redirect: "error",
      });
    } catch {
      /* best effort */
    }
  },
};

export class TraktReconnectError extends HttpError {
  constructor() {
    super(401, "trakt_reconnect", "Reconnect Trakt to keep your movies and TV in sync");
  }
}

async function markLost(accountId: string) {
  await db().query("UPDATE trakt_connections SET grant_lost = true, grant_sealed = NULL, refresh_claim = NULL WHERE account_id = $1", [accountId]);
}

/**
 * A valid Trakt access token, refreshing at most once across instances. Trakt refresh tokens are
 * single-use, so the rotated pair is stored before use, and any failed or ambiguous refresh marks
 * only the Trakt connection for reconnection; it is never retried with the same refresh token.
 */
export async function traktAccessToken(accountId: string): Promise<string> {
  const cfg = getConfig();
  if (!cfg.trakt) throw new TraktReconnectError();
  for (let attempt = 0; attempt < 8; attempt++) {
    const { rows } = await db().query<{ grant_sealed: string | null; fresh: boolean; grant_lost: boolean; disconnected: boolean }>(
      `SELECT grant_sealed, grant_lost, disconnected_at IS NOT NULL AS disconnected, access_expires_at > now() + interval '60 seconds' AS fresh
         FROM trakt_connections WHERE account_id = $1`,
      [accountId],
    );
    const row = rows[0];
    if (!row || row.disconnected || row.grant_lost || !row.grant_sealed) throw new TraktReconnectError();
    const grant = JSON.parse(unseal(cfg.tokenKey, row.grant_sealed, aad(accountId))) as Grant;
    if (row.fresh) return grant.access;
    if (!grant.refresh) {
      await markLost(accountId);
      throw new TraktReconnectError();
    }
    const claim = randomUUID();
    const claimed = await db().query(
      `UPDATE trakt_connections SET refresh_claim = $2, refresh_claimed_at = now()
        WHERE account_id = $1 AND grant_lost = false AND (refresh_claim IS NULL OR refresh_claimed_at < now() - interval '30 seconds')
        RETURNING account_id`,
      [accountId, claim],
    );
    if (!claimed.rows.length) {
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
      continue;
    }
    let tokens: OAuthTokens;
    try {
      tokens = await tokenRequest(cfg, {
        refresh_token: grant.refresh,
        client_id: cfg.trakt.clientId,
        redirect_uri: traktRedirectUri(cfg),
        grant_type: "refresh_token",
      });
    } catch {
      await markLost(accountId);
      throw new TraktReconnectError();
    }
    const sealed = seal(cfg.tokenKey, JSON.stringify({ access: tokens.access, refresh: tokens.refresh ?? grant.refresh } satisfies Grant), aad(accountId));
    await db().query("UPDATE trakt_connections SET grant_sealed = $2, access_expires_at = $3, refresh_claim = NULL WHERE account_id = $1 AND refresh_claim = $4", [
      accountId,
      sealed,
      expiry(tokens),
      claim,
    ]);
    return tokens.access;
  }
  throw new HttpError(503, "busy", "Still reconnecting to Trakt. Try again in a moment.", { retryAfter: 2 });
}

/** Call Trakt for an owner; one transparent refresh when `fn` throws `TraktUnauthorized`. */
export async function withTraktToken<T>(accountId: string, fn: (token: string) => Promise<T>): Promise<T> {
  const token = await traktAccessToken(accountId);
  try {
    return await fn(token);
  } catch (e) {
    if (e instanceof TraktUnauthorized) {
      await db().query("UPDATE trakt_connections SET access_expires_at = now() - interval '1 minute' WHERE account_id = $1", [accountId]);
      return fn(await traktAccessToken(accountId));
    }
    throw e;
  }
}
