import "server-only";
import { randomUUID } from "node:crypto";
import * as oauth from "oauth4webapi";
import { z } from "zod";
import { db, type Queryable } from "./db";
import { availability, getConfig, redirectUri, SCOPES, type Config } from "./config";
import { randomToken, seal, sha256, unseal } from "./crypto";
import { graphql, ME_QUERY, parseMe, ProviderError } from "./hardcover";
import { body, clientIp, cookieName, cookies, HttpError, json, notFound, rateLimit, setCookie, unauthorized } from "./http";
import { traktProvider } from "./trakt-auth";

const SESSION_DAYS = 30;
const ATTEMPT_MINUTES = 10;
/** Changing sign-in methods or linking a provider needs a session issued this recently. */
export const RECENT_AUTH_MINUTES = 10;

export type Account = {
  id: string;
  /** Hardcover subject; kept after a disconnect as the identity reservation. */
  hardcover_user_id: number | null;
  /** Display name. */
  username: string;
  grant_lost: boolean;
  library_revision: number;
  last_synced_at: string | null;
  all_read_created: boolean;
  hardcover_connected: boolean;
  /** Hash of the session token this request used. */
  session_hash: string;
  /** The session was issued within RECENT_AUTH_MINUTES. */
  recent_auth: boolean;
};

type Grant = { access: string; refresh: string | null };

// ---------------------------------------------------------------------------
// Provider registry
// ---------------------------------------------------------------------------

export type ProviderId = "hardcover" | "trakt";
export const PROVIDER_IDS: ProviderId[] = ["hardcover", "trakt"];
export type OAuthTokens = { access: string; refresh: string | null; expiresIn: number };
export type ProviderIdentity = { subject: string; username: string };

/** What the shared OAuth attempt, login and linking code needs from a provider. */
export type OAuthProvider = {
  id: ProviderId;
  label: string;
  configured(cfg: Config): boolean;
  authorizeUrl(cfg: Config, p: { state: string; challenge: string }): string;
  /** Validate the callback and exchange the code; throws on any failure. */
  exchange(cfg: Config, callback: URLSearchParams, state: string, verifier: string): Promise<OAuthTokens>;
  /** The stable subject and a display username for the tokens' owner; throws on failure. */
  identify(cfg: Config, tokens: OAuthTokens): Promise<ProviderIdentity>;
  /** The account holding a subject (connected or disconnected), if any. */
  owner(q: Queryable, subject: string): Promise<{ accountId: string; disconnected: boolean } | null>;
  /** The subject linked to an account (connected or disconnected), if any. */
  linked(q: Queryable, accountId: string): Promise<{ subject: string; disconnected: boolean } | null>;
  /** Create a brand-new account owning this identity. False when the subject was taken meanwhile. */
  createAccount(q: Queryable, cfg: Config, accountId: string, identity: ProviderIdentity, tokens: OAuthTokens): Promise<boolean>;
  /** Store a fresh grant for this identity on the account and mark it connected. */
  connect(q: Queryable, cfg: Config, accountId: string, identity: ProviderIdentity, tokens: OAuthTokens): Promise<void>;
  /** Clear the grant and mark disconnected, keeping the subject. Returns the old sealed grant. */
  disconnect(q: Queryable, accountId: string): Promise<string | null>;
  /** Best-effort revocation of a sealed grant. Never throws. */
  revoke(cfg: Config, accountId: string, sealed: string): Promise<void>;
};

const as = (cfg: Config): oauth.AuthorizationServer => ({
  issuer: cfg.provider.issuer,
  authorization_endpoint: cfg.provider.authorize,
  token_endpoint: cfg.provider.token,
  revocation_endpoint: cfg.provider.revoke,
  authorization_response_iss_parameter_supported: true,
});
const hc = (cfg: Config) => {
  if (!cfg.hardcover) throw new HttpError(503, "unavailable", "Hardcover isn't available on this server");
  return cfg.hardcover;
};
const client = (cfg: Config): oauth.Client => ({ client_id: hc(cfg).clientId });
const clientAuth = (cfg: Config) => oauth.ClientSecretBasic(hc(cfg).clientSecret);
const opts = (cfg: Config) => (cfg.provider.insecure ? { [oauth.allowInsecureRequests]: true } : {});
const expiry = (t: OAuthTokens) => new Date(Date.now() + t.expiresIn * 1000).toISOString();
const sealHardcover = (cfg: Config, accountId: string, t: OAuthTokens) => seal(cfg.tokenKey, JSON.stringify({ access: t.access, refresh: t.refresh } satisfies Grant), accountId);

const hardcoverProvider: OAuthProvider = {
  id: "hardcover",
  label: "Hardcover",
  configured: (cfg) => !!cfg.hardcover,
  authorizeUrl(cfg, { state, challenge }) {
    const url = new URL(cfg.provider.authorize);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: hc(cfg).clientId,
      redirect_uri: redirectUri(cfg),
      scope: SCOPES,
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
    }).toString();
    return url.toString();
  },
  async exchange(cfg, callback, state, verifier) {
    const params = oauth.validateAuthResponse(as(cfg), client(cfg), callback, state);
    const res = await oauth.authorizationCodeGrantRequest(as(cfg), client(cfg), clientAuth(cfg), params, redirectUri(cfg), verifier, opts(cfg));
    const t = await oauth.processAuthorizationCodeResponse(as(cfg), client(cfg), res);
    return { access: t.access_token, refresh: t.refresh_token ?? null, expiresIn: t.expires_in ?? 3600 };
  },
  async identify(_cfg, tokens) {
    const me = parseMe(await graphql(tokens.access, ME_QUERY));
    return { subject: String(me.id), username: me.username };
  },
  async owner(q, subject) {
    const { rows } = await q.query<{ id: string; disconnected: boolean }>("SELECT id, hardcover_disconnected_at IS NOT NULL AS disconnected FROM accounts WHERE hardcover_user_id = $1", [subject]);
    return rows[0] ? { accountId: rows[0].id, disconnected: rows[0].disconnected } : null;
  },
  async linked(q, accountId) {
    const { rows } = await q.query<{ subject: string | null; disconnected: boolean }>(
      "SELECT hardcover_user_id::text AS subject, hardcover_disconnected_at IS NOT NULL AS disconnected FROM accounts WHERE id = $1",
      [accountId],
    );
    return rows[0]?.subject ? { subject: rows[0].subject, disconnected: rows[0].disconnected } : null;
  },
  async createAccount(q, cfg, accountId, identity, tokens) {
    const { rows } = await q.query(
      `INSERT INTO accounts(id, hardcover_user_id, username, hardcover_username, grant_sealed, access_expires_at, grant_lost)
       VALUES ($1, $2, $3, $3, $4, $5, false) ON CONFLICT (hardcover_user_id) DO NOTHING RETURNING id`,
      [accountId, identity.subject, identity.username, sealHardcover(cfg, accountId, tokens), expiry(tokens)],
    );
    return rows.length === 1;
  },
  async connect(q, cfg, accountId, identity, tokens) {
    // The display name follows the Hardcover username only while it was derived from it.
    await q.query(
      `UPDATE accounts SET hardcover_user_id = $2,
         username = CASE WHEN hardcover_username IS NOT NULL AND username = hardcover_username THEN $3 ELSE username END,
         hardcover_username = $3, grant_sealed = $4, access_expires_at = $5, grant_lost = false, refresh_claim = NULL, hardcover_disconnected_at = NULL
       WHERE id = $1`,
      [accountId, identity.subject, identity.username, sealHardcover(cfg, accountId, tokens), expiry(tokens)],
    );
  },
  async disconnect(q, accountId) {
    const { rows } = await q.query<{ grant_sealed: string | null }>("SELECT grant_sealed FROM accounts WHERE id = $1", [accountId]);
    await q.query("UPDATE accounts SET hardcover_disconnected_at = now(), grant_sealed = NULL, grant_lost = false, refresh_claim = NULL WHERE id = $1", [accountId]);
    await q.query("UPDATE sync_runs SET phase = 'failed', error = 'disconnected', finished_at = now() WHERE account_id = $1 AND phase IN ('books', 'lists', 'list_books')", [accountId]);
    return rows[0]?.grant_sealed ?? null;
  },
  async revoke(cfg, accountId, sealed) {
    if (!cfg.hardcover) return;
    try {
      const grant = JSON.parse(unseal(cfg.tokenKey, sealed, accountId)) as Grant;
      const token = grant.refresh ?? grant.access;
      const res = await oauth.revocationRequest(as(cfg), client(cfg), clientAuth(cfg), token, opts(cfg));
      await oauth.processRevocationResponse(res).catch(() => undefined);
    } catch {
      /* best effort */
    }
  },
};

export const PROVIDERS: Record<ProviderId, OAuthProvider> = { hardcover: hardcoverProvider, trakt: traktProvider };

function providerOf(id: string): OAuthProvider {
  if (!(PROVIDER_IDS as string[]).includes(id)) throw notFound();
  return PROVIDERS[id as ProviderId];
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

function redirect(location: string, setCookies: string[] = []): Response {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  for (const c of setCookies) headers.append("Set-Cookie", c);
  return new Response(null, { status: 303, headers });
}

/** Create a session for the account; returns its Set-Cookie header value. */
export async function issueSession(accountId: string, q: Queryable = db()): Promise<string> {
  const token = randomToken();
  await q.query("INSERT INTO sessions(token_hash, account_id, expires_at) VALUES ($1, $2, now() + ($3 || ' days')::interval)", [sha256(token), accountId, String(SESSION_DAYS)]);
  return setCookie(cookieName("bs_session"), token, SESSION_DAYS * 86400);
}

export async function currentAccount(req: Request): Promise<Account | null> {
  return accountForSession(cookies(req).get(cookieName("bs_session")));
}

/** For server components: resolve the reader from the raw session cookie value. */
export async function accountForSession(token: string | undefined): Promise<Account | null> {
  if (!token) return null;
  const { rows } = await db().query<Account>(
    `SELECT a.id, a.hardcover_user_id, a.username, a.grant_lost, a.library_revision, a.last_synced_at, a.all_read_created,
            (a.hardcover_user_id IS NOT NULL AND a.hardcover_disconnected_at IS NULL) AS hardcover_connected,
            s.token_hash AS session_hash,
            s.created_at > now() - ($2 || ' minutes')::interval AS recent_auth
       FROM sessions s JOIN accounts a ON a.id = s.account_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [sha256(token), String(RECENT_AUTH_MINUTES)],
  );
  return rows[0] ?? null;
}

export async function requireAccount(req: Request): Promise<Account> {
  const a = await currentAccount(req);
  if (!a) throw unauthorized();
  return a;
}

/** Adding or removing sign-in methods and linking providers need a fresh sign-in. */
export function requireRecentAuth(account: Account) {
  if (!account.recent_auth) throw new HttpError(403, "reauth", "For your safety, sign in again before changing how you sign in.");
}

/**
 * Lock the account row and count its usable sign-in methods. Callers run this inside a transaction,
 * so two concurrent removals can never leave an account with none.
 */
export async function lockMethods(tx: Queryable, accountId: string): Promise<{ passkeys: number; hardcover: boolean; trakt: boolean; total: number }> {
  const { rows } = await tx.query<{ hardcover: boolean }>(
    "SELECT hardcover_user_id IS NOT NULL AND hardcover_disconnected_at IS NULL AS hardcover FROM accounts WHERE id = $1 FOR UPDATE",
    [accountId],
  );
  if (!rows[0]) throw unauthorized();
  const pk = await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM passkeys WHERE account_id = $1", [accountId]);
  const tr = await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM trakt_connections WHERE account_id = $1 AND disconnected_at IS NULL", [accountId]);
  const passkeys = Number(pk.rows[0].n);
  const trakt = Number(tr.rows[0].n) > 0;
  return { passkeys, hardcover: rows[0].hardcover, trakt, total: passkeys + (rows[0].hardcover ? 1 : 0) + (trakt ? 1 : 0) };
}

// ---------------------------------------------------------------------------
// OAuth attempts: login and linking share one path
// ---------------------------------------------------------------------------

const RETURN_PATHS = new Set(["/", "/account", "/library"]);

type Attempt = {
  provider: string;
  intent: "login" | "link";
  binding_hash: string;
  verifier: string;
  return_to: string;
  link_account_id: string | null;
  link_session_hash: string | null;
  expired: boolean;
};

async function createAttempt(cfg: Config, p: OAuthProvider, a: { intent: "login" | "link"; returnTo: string; accountId?: string; sessionHash?: string }) {
  const state = oauth.generateRandomState();
  const verifier = oauth.generateRandomCodeVerifier();
  const binding = randomToken();
  const challenge = await oauth.calculatePKCECodeChallenge(verifier);
  await db().query("DELETE FROM oauth_attempts WHERE expires_at < now()");
  await db().query(
    `INSERT INTO oauth_attempts(state_hash, binding_hash, verifier, return_to, expires_at, provider, intent, link_account_id, link_session_hash)
     VALUES ($1, $2, $3, $4, now() + ($5 || ' minutes')::interval, $6, $7, $8, $9)`,
    [sha256(state), sha256(binding), verifier, a.returnTo, String(ATTEMPT_MINUTES), p.id, a.intent, a.accountId ?? null, a.sessionHash ?? null],
  );
  return { url: p.authorizeUrl(cfg, { state, challenge }), cookie: setCookie(cookieName("bs_oauth"), binding, ATTEMPT_MINUTES * 60) };
}

const signinPath = (p: OAuthProvider, reason: string) => `/?signin=${reason}${p.id === "hardcover" ? "" : `&provider=${p.id}`}`;

/** GET /api/auth/start and /api/auth/trakt/start: sign in (or sign up) with a provider. */
export async function beginLogin(req: Request, providerId: ProviderId = "hardcover"): Promise<Response> {
  const cfg = getConfig();
  const p = PROVIDERS[providerId];
  await rateLimit("login", clientIp(req));
  if (!p.configured(cfg)) return redirect(signinPath(p, "unavailable"));
  const requested = new URL(req.url).searchParams.get("return") ?? "/";
  const { url, cookie } = await createAttempt(cfg, p, { intent: "login", returnTo: RETURN_PATHS.has(requested) ? requested : "/" });
  return redirect(url, [cookie]);
}

/** POST /api/account/link/:provider: start linking a provider to the signed-in account. */
export async function beginLink(req: Request, account: Account, providerId: string): Promise<Response> {
  const p = providerOf(providerId);
  await body(req, z.object({}).strict());
  const cfg = getConfig();
  if (!p.configured(cfg)) throw new HttpError(409, "unavailable", `${p.label} isn't available on this server`);
  await rateLimit("login", `link:${account.id}`);
  requireRecentAuth(account);
  const { url, cookie } = await createAttempt(cfg, p, { intent: "link", returnTo: "/account", accountId: account.id, sessionHash: account.session_hash });
  return json({ url }, 200, { "Set-Cookie": cookie });
}

class SubjectRace extends Error {}

/** GET /api/auth/callback and /api/auth/trakt/callback. */
export async function completeLogin(req: Request, providerId: ProviderId = "hardcover"): Promise<Response> {
  const cfg = getConfig();
  const p = PROVIDERS[providerId];
  const url = new URL(req.url);
  const clearBinding = setCookie(cookieName("bs_oauth"), "", 0);
  let intent: "login" | "link" = "login";
  const fail = (reason: string) =>
    redirect(intent === "link" ? `/account?link=${reason}&provider=${p.id}` : signinPath(p, reason), [clearBinding]);

  const state = url.searchParams.get("state");
  // The state is single-use: consume it before anything else, even on a provider error.
  const attempt = state
    ? (
        await db().query<Attempt>(
          `DELETE FROM oauth_attempts WHERE state_hash = $1
           RETURNING provider, intent, binding_hash, verifier, return_to, link_account_id, link_session_hash, expires_at < now() AS expired`,
          [sha256(state)],
        )
      ).rows[0]
    : undefined;
  if (attempt?.intent === "link") intent = "link";
  if (url.searchParams.get("error")) return fail(url.searchParams.get("error") === "access_denied" ? "denied" : "failed");
  if (!state) return fail("failed");
  const binding = cookies(req).get(cookieName("bs_oauth"));
  if (!attempt || attempt.expired || !binding || sha256(binding) !== attempt.binding_hash) return fail("expired");
  // A state minted for one provider is never accepted on another provider's callback.
  if (attempt.provider !== p.id) return fail("failed");
  if (!p.configured(cfg)) return fail("unavailable");

  // Linking must complete in the same signed-in session that asked for it.
  let linkSession: Account | null = null;
  if (intent === "link") {
    linkSession = await currentAccount(req);
    if (!linkSession || !attempt.link_account_id || linkSession.id !== attempt.link_account_id || linkSession.session_hash !== attempt.link_session_hash) return fail("switched");
  }

  let tokens: OAuthTokens;
  let identity: ProviderIdentity;
  try {
    tokens = await p.exchange(cfg, url.searchParams, state, attempt.verifier);
    identity = await p.identify(cfg, tokens);
  } catch {
    return fail("failed");
  }

  if (intent === "link") {
    const owner = linkSession!.id;
    let outcome: "ok" | "taken" | "different";
    try {
      outcome = await db().transaction(async (tx) => {
        await lockMethods(tx, owner);
        const holder = await p.owner(tx, identity.subject);
        if (holder && holder.accountId !== owner) return "taken";
        const current = await p.linked(tx, owner);
        if (current && current.subject !== identity.subject) return "different";
        await p.connect(tx, cfg, owner, identity, tokens);
        return "ok";
      });
    } catch (e) {
      // A concurrent link of the same identity elsewhere hits the unique subject constraint.
      if ((e as { code?: string })?.code !== "23505") throw e;
      outcome = "taken";
    }
    if (outcome !== "ok") return fail(outcome);
    // Fresh proof of sign-in: replace the session that started the link.
    await db().query("DELETE FROM sessions WHERE token_hash = $1", [linkSession!.session_hash]);
    const session = await issueSession(owner);
    return redirect(`/account?linked=${p.id}`, [clearBinding, session]);
  }

  // Login resolves strictly by the provider's stable subject; never by username, never the current session.
  let accountId: string | null = null;
  for (let i = 0; i < 3 && !accountId; i++) {
    try {
      const r = await db().transaction(async (tx): Promise<string | "disconnected"> => {
        const holder = await p.owner(tx, identity.subject);
        if (holder) {
          if (holder.disconnected) return "disconnected";
          await p.connect(tx, cfg, holder.accountId, identity, tokens);
          return holder.accountId;
        }
        const id = randomUUID();
        if (!(await p.createAccount(tx, cfg, id, identity, tokens))) throw new SubjectRace();
        return id;
      });
      if (r === "disconnected") return fail("disconnected");
      accountId = r;
    } catch (e) {
      if (!(e instanceof SubjectRace)) throw e;
    }
  }
  if (!accountId) return fail("failed");
  const session = await issueSession(accountId);
  return redirect(attempt.return_to || "/", [clearBinding, session]);
}

/** DELETE /api/account/link/:provider: stop syncing and drop the grant; keep the identity reservation and data. */
export async function unlinkProvider(req: Request, account: Account, providerId: string): Promise<Response> {
  const p = providerOf(providerId);
  await body(req, z.object({ confirmed: z.literal(true) }).strict());
  await rateLimit("login", `link:${account.id}`);
  requireRecentAuth(account);
  const cfg = getConfig();
  const sealed = await db().transaction(async (tx) => {
    const methods = await lockMethods(tx, account.id);
    const linked = await p.linked(tx, account.id);
    if (!linked || linked.disconnected) throw new HttpError(409, "not_connected", `${p.label} isn't connected`);
    if (methods.total <= 1) throw new HttpError(409, "last_method", `Add a passkey or another service before disconnecting ${p.label}, so you can still sign in.`);
    const old = await p.disconnect(tx, account.id);
    if (p.id === "trakt") await tx.query(CANCEL_TRAKT_RUNS, [account.id, "disconnected"]);
    return old;
  });
  if (sealed) await p.revoke(cfg, account.id, sealed);
  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// Account summary
// ---------------------------------------------------------------------------

export type ConnectionState = "connected" | "reconnect" | "disconnected" | "none";
export type ConnectionSummary = { available: boolean; state: ConnectionState; connected: boolean; username: string | null; lastSyncedAt: string | null };
export type PasskeySummary = { id: string; createdAt: string; lastUsedAt: string | null };

/** An opaque, stable handle for a passkey: never the credential id itself. */
export const passkeyHandle = (credentialId: string) => sha256(`passkey:${credentialId}`).slice(0, 24);

const stateOf = (linked: boolean, disconnected: boolean, lost: boolean): ConnectionState => (!linked ? "none" : disconnected ? "disconnected" : lost ? "reconnect" : "connected");

/** GET /api/me (without publishing): identity, connections and passkeys. Never exposes grants. */
export async function describeAccount(account: Account) {
  const avail = availability();
  const { rows: hcRows } = await db().query<{ username: string | null; display_name: string | null; linked: boolean; disconnected: boolean; grant_lost: boolean; last_synced_at: string | null }>(
    `SELECT hardcover_username AS username, display_name, hardcover_user_id IS NOT NULL AS linked, hardcover_disconnected_at IS NOT NULL AS disconnected, grant_lost, last_synced_at
       FROM accounts WHERE id = $1`,
    [account.id],
  );
  const h = hcRows[0];
  const { rows: trRows } = await db().query<{ username: string; disconnected: boolean; grant_lost: boolean; last_synced_at: string | null }>(
    "SELECT username, disconnected_at IS NOT NULL AS disconnected, grant_lost, last_synced_at FROM trakt_connections WHERE account_id = $1",
    [account.id],
  );
  const t = trRows[0];
  const { rows: pk } = await db().query<{ credential_id: string; created_at: string; last_used_at: string | null }>(
    "SELECT credential_id, created_at, last_used_at FROM passkeys WHERE account_id = $1 ORDER BY created_at",
    [account.id],
  );
  const hState = stateOf(!!h?.linked, !!h?.disconnected, !!h?.grant_lost);
  const tState = stateOf(!!t, !!t?.disconnected, !!t?.grant_lost);
  return {
    account: {
      id: account.id,
      username: account.username,
      displayName: h?.display_name ?? null,
      grantLost: hState === "reconnect",
      lastSyncedAt: account.last_synced_at,
      libraryRevision: account.library_revision,
      recentAuth: account.recent_auth,
    },
    connections: {
      hardcover: { available: avail.hardcover, state: hState, connected: hState === "connected" || hState === "reconnect", username: h?.linked ? h.username : null, lastSyncedAt: h?.linked ? h.last_synced_at : null },
      trakt: { available: avail.trakt, state: tState, connected: tState === "connected" || tState === "reconnect", username: t ? t.username : null, lastSyncedAt: t ? t.last_synced_at : null },
    } satisfies Record<ProviderId, ConnectionSummary>,
    passkeys: pk.map((r) => ({ id: passkeyHandle(r.credential_id), createdAt: r.created_at, lastUsedAt: r.last_used_at })) satisfies PasskeySummary[],
  };
}

export async function setDisplayName(account: Account, name: string | null): Promise<void> {
  await db().query("UPDATE accounts SET display_name = $2 WHERE id = $1", [account.id, name]);
}

// ---------------------------------------------------------------------------
// Hardcover access tokens
// ---------------------------------------------------------------------------

export class ReconnectError extends HttpError {
  constructor() {
    super(401, "reconnect", "Reconnect Hardcover to keep your library in sync");
  }
}

/**
 * A valid access token, refreshing at most once across instances. Refresh tokens rotate on every use,
 * so the new pair is stored before it is used, and an ambiguous failure is never retried with the
 * same refresh token: the reader reconnects instead.
 */
export async function accessToken(accountId: string): Promise<string> {
  const cfg = getConfig();
  if (!cfg.hardcover) throw new ReconnectError();
  for (let attempt = 0; attempt < 8; attempt++) {
    const { rows } = await db().query<{ grant_sealed: string | null; fresh: boolean; grant_lost: boolean }>(
      "SELECT grant_sealed, grant_lost, access_expires_at > now() + interval '60 seconds' AS fresh FROM accounts WHERE id = $1",
      [accountId],
    );
    const row = rows[0];
    if (!row || row.grant_lost || !row.grant_sealed) throw new ReconnectError();
    const grant = JSON.parse(unseal(cfg.tokenKey, row.grant_sealed, accountId)) as Grant;
    if (row.fresh) return grant.access;
    if (!grant.refresh) {
      await markLost(accountId);
      throw new ReconnectError();
    }
    const claim = randomUUID();
    const claimed = await db().query(
      `UPDATE accounts SET refresh_claim = $2, refresh_claimed_at = now()
        WHERE id = $1 AND grant_lost = false AND (refresh_claim IS NULL OR refresh_claimed_at < now() - interval '30 seconds')
        RETURNING id`,
      [accountId, claim],
    );
    if (!claimed.rows.length) {
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
      continue;
    }
    let tokens: oauth.TokenEndpointResponse;
    try {
      const res = await oauth.refreshTokenGrantRequest(as(cfg), client(cfg), clientAuth(cfg), grant.refresh, opts(cfg));
      tokens = await oauth.processRefreshTokenResponse(as(cfg), client(cfg), res);
    } catch {
      // Definitive rejection or ambiguous failure: the refresh token may be spent. Never reuse it.
      await markLost(accountId);
      throw new ReconnectError();
    }
    const sealed = seal(cfg.tokenKey, JSON.stringify({ access: tokens.access_token, refresh: tokens.refresh_token ?? grant.refresh } satisfies Grant), accountId);
    await db().query(
      "UPDATE accounts SET grant_sealed = $2, access_expires_at = $3, refresh_claim = NULL WHERE id = $1 AND refresh_claim = $4",
      [accountId, sealed, new Date(Date.now() + (tokens.expires_in ?? 3600) * 1000).toISOString(), claim],
    );
    return tokens.access_token;
  }
  throw new HttpError(503, "busy", "Still reconnecting to Hardcover. Try again in a moment.", { retryAfter: 2 });
}

async function markLost(accountId: string) {
  await db().query("UPDATE accounts SET grant_lost = true, grant_sealed = NULL, refresh_claim = NULL WHERE id = $1", [accountId]);
}

/** Call Hardcover for a reader; one transparent refresh if the access token was rejected early. */
export async function withToken<T>(accountId: string, fn: (token: string) => Promise<T>): Promise<T> {
  const token = await accessToken(accountId);
  try {
    return await fn(token);
  } catch (e) {
    if (e instanceof ProviderError && e.kind === "unauthorized") {
      await db().query("UPDATE accounts SET access_expires_at = now() - interval '1 minute' WHERE id = $1", [accountId]);
      return fn(await accessToken(accountId));
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Sign out and deletion
// ---------------------------------------------------------------------------

export async function logout(req: Request): Promise<Response> {
  const token = cookies(req).get(cookieName("bs_session"));
  if (token) await db().query("DELETE FROM sessions WHERE token_hash = $1", [sha256(token)]);
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Set-Cookie": setCookie(cookieName("bs_session"), "", 0) },
  });
}

/** Stop an active Trakt sync; the version bump turns an in-flight page into a no-op. */
const CANCEL_TRAKT_RUNS =
  "UPDATE trakt_runs SET phase = 'failed', error = $2, version = version + 1, finished_at = now(), updated_at = now() WHERE account_id = $1 AND phase NOT IN ('done', 'failed')";

/** Delete everything we hold for the reader. Revokes every provider grant best-effort; never touches their data there. */
export async function deleteAccount(account: Account): Promise<Response> {
  const cfg = getConfig();
  await db().query(CANCEL_TRAKT_RUNS, [account.id, "deleted"]);
  const { rows } = await db().query<{ grant_sealed: string | null }>("SELECT grant_sealed FROM accounts WHERE id = $1", [account.id]);
  const { rows: tr } = await db().query<{ grant_sealed: string | null }>("SELECT grant_sealed FROM trakt_connections WHERE account_id = $1", [account.id]);
  await Promise.all([
    rows[0]?.grant_sealed ? hardcoverProvider.revoke(cfg, account.id, rows[0].grant_sealed) : undefined,
    tr[0]?.grant_sealed ? traktProvider.revoke(cfg, account.id, tr[0].grant_sealed) : undefined,
  ]);
  await db().query("DELETE FROM accounts WHERE id = $1", [account.id]);
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Set-Cookie": setCookie(cookieName("bs_session"), "", 0) },
  });
}
