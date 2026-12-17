// Provider sign-in and linking: Trakt sign-in, explicit linking to the signed-in owner, conflicts,
// switched sessions, disconnect with the last-method guard, reconnect and deletion.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ageSession, call, freshDb, loginCallback, ORIGIN, sessionFor, setCookieValue, signIn, startLogin, stubProvider, stubTrakt, testEnv, TRAKT_CLIENT, type Stub, type TraktStub } from "./support";
import { db } from "@/server/db";
import { getConfig } from "@/server/config";
import { unseal } from "@/server/crypto";
import { traktAccessToken, TraktReconnectError } from "@/server/trakt-auth";
import { defaultConfig } from "@/domain/types";

const HC_ISS = "https://api.hardcover.app";

let hc: Stub;
let trakt: TraktStub;
beforeEach(async () => {
  vi.unstubAllGlobals();
  testEnv({ trakt: true });
  await freshDb();
  hc = stubProvider();
  trakt = stubTrakt();
});

/** Full Trakt sign-in through the stub; returns the redirect and session. */
async function traktLogin(session?: string) {
  const { state, binding } = await startLogin("trakt");
  return loginCallback({ code: "c", state }, binding, { provider: "trakt", session });
}

/** POST /api/account/link/:provider, then complete the callback in the given session. */
async function link(provider: "hardcover" | "trakt", session: string, callbackSession: string | null = session) {
  const { dispatch } = await import("@/server/routes");
  const res = await dispatch(
    new Request(`${ORIGIN}/api/account/link/${provider}`, { method: "POST", headers: { origin: ORIGIN, cookie: `bs_session=${session}`, "content-type": "application/json" }, body: "{}" }),
    ["account", "link", provider],
  );
  const body = await res.json();
  if (res.status !== 200) return { start: { status: res.status, body }, status: res.status, location: null as string | null, session: undefined as string | undefined };
  const binding = setCookieValue(res.headers, "bs_oauth")!;
  const state = new URL(body.url).searchParams.get("state")!;
  const params: Record<string, string> = provider === "hardcover" ? { code: "c", state, iss: HC_ISS } : { code: "c", state };
  const r = await loginCallback(params, binding, { provider, session: callbackSession ?? undefined });
  return { start: { status: res.status, body }, ...r };
}

const accounts = async () => (await db().query<{ id: string }>("SELECT id FROM accounts ORDER BY created_at")).rows.map((r) => r.id);
const traktRow = async (accountId: string) =>
  (await db().query<{ subject: string; username: string; grant_sealed: string | null; grant_lost: boolean; disconnected_at: string | null }>("SELECT * FROM trakt_connections WHERE account_id = $1", [accountId])).rows[0];

describe("Trakt sign-in", () => {
  it("authorizes with PKCE and no secret, exchanges JSON, identifies by uuid and creates one account atomically", async () => {
    const { location } = await startLogin("trakt");
    expect(location.origin + location.pathname).toBe("https://auth.trakt.tv/oauth/authorize");
    expect(location.searchParams.get("client_id")).toBe(TRAKT_CLIENT);
    expect(location.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/trakt/callback`);
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    expect(location.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(location.searchParams.has("client_secret")).toBe(false);

    const r = await traktLogin();
    expect(r.status).toBe(303);
    expect(r.location).toBe("/");
    expect(r.session).toBeTruthy();
    const body = trakt.tokenBodies[0];
    expect(Object.keys(body).sort()).toEqual(["client_id", "code", "code_verifier", "grant_type", "redirect_uri"]);
    expect(body).toMatchObject({ client_id: TRAKT_CLIENT, code: "c", grant_type: "authorization_code", redirect_uri: `${ORIGIN}/api/auth/trakt/callback` });
    const h = trakt.settingsHeaders[0];
    expect(h["trakt-api-key"]).toBe(TRAKT_CLIENT);
    expect(h["trakt-api-version"]).toBe("2");
    expect(h.authorization).toMatch(/^Bearer tat-/);
    expect(h["user-agent"]).toMatch(/^SwipeSort\//);

    const ids = await accounts();
    expect(ids).toHaveLength(1);
    const row = await traktRow(ids[0]);
    expect(row).toMatchObject({ subject: "trakt-uuid-1", username: "watcher", grant_lost: false });
    const grant = JSON.parse(unseal(getConfig().tokenKey, row.grant_sealed!, `${ids[0]}:trakt`));
    expect(grant.access).toMatch(/^tat-/);
    expect(() => unseal(getConfig().tokenKey, row.grant_sealed!, ids[0])).toThrow();
    const me = await call("GET", "/api/me", { session: r.session });
    expect(me.body.account.username).toBe("watcher");
    expect(me.body.connections.trakt).toMatchObject({ available: true, state: "connected", connected: true, username: "watcher" });
    expect(me.body.connections.hardcover).toMatchObject({ available: true, state: "none", connected: false });
    expect(JSON.stringify(me.body)).not.toMatch(/tat-|trt-|grant_sealed/);
    expect(hc.calls).toEqual([]);
  });

  it("signs the same Trakt user back into the same account and never merges by username", async () => {
    const first = await traktLogin();
    const again = await traktLogin();
    expect((await call("GET", "/api/me", { session: again.session })).body.account.id).toBe((await call("GET", "/api/me", { session: first.session })).body.account.id);
    trakt.user = { uuid: "trakt-uuid-2", username: "watcher" };
    const other = await traktLogin();
    expect(await accounts()).toHaveLength(2);
    expect((await call("GET", "/api/me", { session: other.session })).body.account.id).not.toBe((await call("GET", "/api/me", { session: first.session })).body.account.id);
  });

  it("does not link silently: a login while signed in resolves by subject only", async () => {
    const { session, accountId } = await signIn();
    const r = await traktLogin(session);
    expect(r.location).toBe("/");
    expect(await traktRow(accountId)).toBeUndefined();
    expect(await accounts()).toHaveLength(2);
  });

  it("rejects a state minted for another provider", async () => {
    const { state, binding } = await startLogin("hardcover");
    const r = await loginCallback({ code: "c", state }, binding, { provider: "trakt" });
    expect(r.location).toBe("/?signin=failed&provider=trakt");
    expect(trakt.calls).toEqual([]);
    expect(await accounts()).toHaveLength(0);
  });

  it("reports provider-specific denial and expiry", async () => {
    const a = await startLogin("trakt");
    expect((await loginCallback({ error: "access_denied", state: a.state }, a.binding, { provider: "trakt" })).location).toBe("/?signin=denied&provider=trakt");
    const b = await startLogin("trakt");
    await db().query("UPDATE oauth_attempts SET expires_at = now() - interval '1 minute'");
    expect((await loginCallback({ code: "c", state: b.state }, b.binding, { provider: "trakt" })).location).toBe("/?signin=expired&provider=trakt");
    expect(trakt.calls).toEqual([]);
  });

  it("is unavailable without a client id, and the app runs with only APP_ORIGIN and TOKEN_KEY", async () => {
    testEnv({ hardcover: false, trakt: false });
    expect((await startLogin("trakt")).location.href).toBe(`${ORIGIN}/?signin=unavailable&provider=trakt`);
    expect((await startLogin("hardcover")).location.href).toBe(`${ORIGIN}/?signin=unavailable`);
    const owner = (await db().query<{ id: string }>("INSERT INTO accounts(id, username) VALUES (gen_random_uuid(), 'Reader X') RETURNING id")).rows[0].id;
    const session = await sessionFor(db(), owner);
    const me = await call("GET", "/api/me", { session });
    expect(me.status).toBe(200);
    expect(me.body.connections.hardcover.available).toBe(false);
    expect(me.body.connections.trakt.available).toBe(false);
    expect((await call("POST", "/api/account/link/trakt", { session, body: {} })).status).toBe(409);
  });
});

describe("linking", () => {
  it("links Trakt to a Hardcover account in the same session and rotates the session", async () => {
    const { session, accountId } = await signIn();
    const r = await link("trakt", session);
    expect(r.start.body.url).toMatch(/^https:\/\/auth\.trakt\.tv\/oauth\/authorize\?/);
    expect(r.location).toBe("/account?linked=trakt");
    expect(r.session).toBeTruthy();
    expect(r.session).not.toBe(session);
    expect((await call("GET", "/api/me", { session })).status).toBe(401);
    const me = await call("GET", "/api/me", { session: r.session });
    expect(me.body.account.id).toBe(accountId);
    expect(me.body.account.username).toBe("reader");
    expect(me.body.connections.trakt.state).toBe("connected");
    expect(me.body.connections.hardcover.state).toBe("connected");
    expect(await accounts()).toHaveLength(1);
    // Trakt now signs into the same account.
    const again = await traktLogin();
    expect((await call("GET", "/api/me", { session: again.session })).body.account.id).toBe(accountId);
  });

  it("links Hardcover to a Trakt-first account", async () => {
    const t = await traktLogin();
    const r = await link("hardcover", t.session!);
    expect(r.location).toBe("/account?linked=hardcover");
    const me = await call("GET", "/api/me", { session: r.session });
    expect(me.body.connections.hardcover).toMatchObject({ state: "connected", username: "reader" });
    expect(me.body.account.username).toBe("watcher");
    expect(await accounts()).toHaveLength(1);
  });

  it("requires a signed-in, same-origin, recent session", async () => {
    expect((await call("POST", "/api/account/link/trakt", { body: {} })).status).toBe(401);
    const { session } = await signIn();
    expect((await call("POST", "/api/account/link/trakt", { session, body: {}, origin: "https://evil.example" })).status).toBe(403);
    expect((await call("POST", "/api/account/link/nope", { session, body: {} })).status).toBe(404);
    await ageSession(session);
    const r = await call("POST", "/api/account/link/trakt", { session, body: {} });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe("reauth");
  });

  it("rejects a callback completed in a different session", async () => {
    const { accountId, session } = await signIn();
    const other = await sessionFor(db(), accountId);
    const r = await link("trakt", session, other);
    expect(r.location).toBe("/account?link=switched&provider=trakt");
    const signedOut = await link("trakt", session, null);
    expect(signedOut.location).toBe("/account?link=switched&provider=trakt");
    expect(trakt.calls).toEqual([]);
    expect(await traktRow(accountId)).toBeUndefined();
  });

  it("refuses an identity already owned elsewhere", async () => {
    await traktLogin(); // trakt-uuid-1 owns its own account
    const { session, accountId } = await signIn();
    const r = await link("trakt", session);
    expect(r.location).toBe("/account?link=taken&provider=trakt");
    expect(r.session).toBeUndefined();
    expect(await traktRow(accountId)).toBeUndefined();
    const { linkMessage } = await import("@/ui/Account");
    expect(linkMessage(new URLSearchParams("link=taken&provider=trakt"))?.text).toBe("That account is already connected. Sign in with it instead.");
  });

  it("refuses a different identity on a linked slot but allows reconnecting the same one", async () => {
    const { session, accountId } = await signIn();
    const first = await link("trakt", session);
    trakt.user = { uuid: "trakt-uuid-9", username: "someone" };
    const r = await link("trakt", first.session!);
    expect(r.location).toBe("/account?link=different&provider=trakt");
    expect((await traktRow(accountId)).subject).toBe("trakt-uuid-1");
    expect(await accounts()).toHaveLength(1);
    trakt.user = { uuid: "trakt-uuid-1", username: "watcher2" };
    const same = await link("trakt", first.session!);
    expect(same.location).toBe("/account?linked=trakt");
    expect((await traktRow(accountId)).username).toBe("watcher2");
  });
});

describe("disconnect", () => {
  it("guards the last sign-in method", async () => {
    const t = await traktLogin();
    const r = await call("DELETE", "/api/account/link/trakt", { session: t.session, body: { confirmed: true } });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("last_method");
    expect((await call("DELETE", "/api/account/link/trakt", { session: t.session, body: {} })).status).toBe(422);
  });

  it("drops the grant, keeps the identity and data, blocks login until reconnected, and revokes", async () => {
    const { session, accountId } = await signIn();
    const linked = await link("trakt", session);
    await call("POST", "/api/shelves", { session: linked.session, body: { name: "Mine", question: "Which book did you like more?", config: defaultConfig() } });
    const r = await call("DELETE", "/api/account/link/trakt", { session: linked.session, body: { confirmed: true } });
    expect(r.status).toBe(200);
    expect(trakt.revoked).toHaveLength(1);
    const row = await traktRow(accountId);
    expect(row.subject).toBe("trakt-uuid-1");
    expect(row.grant_sealed).toBeNull();
    expect(row.disconnected_at).not.toBeNull();
    expect((await db().query("SELECT 1 FROM shelves WHERE account_id = $1", [accountId])).rows).toHaveLength(1);
    const me = await call("GET", "/api/me", { session: linked.session });
    expect(me.body.connections.trakt).toMatchObject({ state: "disconnected", connected: false });
    await expect(traktAccessToken(accountId)).rejects.toBeInstanceOf(TraktReconnectError);

    // A disconnected login neither signs in nor creates or takes over another account.
    const login = await traktLogin();
    expect(login.location).toBe("/?signin=disconnected&provider=trakt");
    expect(login.session).toBeUndefined();
    expect(await accounts()).toHaveLength(1);

    // Same-source reconnection from the signed-in owner.
    const back = await link("trakt", linked.session!);
    expect(back.location).toBe("/account?linked=trakt");
    expect((await traktRow(accountId)).disconnected_at).toBeNull();
    expect((await traktLogin()).location).toBe("/");
  });

  it("disconnects Hardcover, stops its sync cleanly and keeps the reservation", async () => {
    const { session, accountId } = await signIn();
    const linked = await link("trakt", session);
    const r = await call("DELETE", "/api/account/link/hardcover", { session: linked.session, body: { confirmed: true } });
    expect(r.status).toBe(200);
    const acct = (await db().query<{ hardcover_user_id: string; grant_sealed: string | null }>("SELECT hardcover_user_id, grant_sealed FROM accounts WHERE id = $1", [accountId])).rows[0];
    expect(Number(acct.hardcover_user_id)).toBe(42);
    expect(acct.grant_sealed).toBeNull();
    hc.calls.length = 0;
    const sync = await call("POST", "/api/sync", { session: linked.session, body: { action: "start" } });
    expect(sync.status).toBe(200);
    expect(sync.body).toMatchObject({ done: true, connected: false, run: null });
    expect((await call("GET", "/api/sync", { session: linked.session })).body.connected).toBe(false);
    expect(hc.calls).toEqual([]);
    const login = await loginCallback({ code: "x", state: (await startLogin()).state, iss: HC_ISS }, undefined);
    expect(login.location).toBe("/?signin=expired");
    const { state, binding } = await startLogin();
    expect((await loginCallback({ code: "x", state, iss: HC_ISS }, binding)).location).toBe("/?signin=disconnected");
  });

  it("lets only one of two concurrent disconnects of the last two methods win", async () => {
    const { session } = await signIn();
    const linked = await link("trakt", session);
    const results = await Promise.all(["hardcover", "trakt"].map((p) => call("DELETE", `/api/account/link/${p}`, { session: linked.session, body: { confirmed: true } })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it("requires recent proof", async () => {
    const { session } = await signIn();
    const linked = await link("trakt", session);
    await ageSession(linked.session!);
    expect((await call("DELETE", "/api/account/link/trakt", { session: linked.session, body: { confirmed: true } })).body.error).toBe("reauth");
  });
});

describe("account without Hardcover", () => {
  it("gets a clean not-connected sync status and no auto-sync trigger", async () => {
    const t = await traktLogin();
    const r = await call("POST", "/api/sync", { session: t.session, body: { action: "start" } });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ run: null, done: true, lastSyncedAt: null, connected: false });
    expect(hc.calls).toEqual([]);
    expect((await call("GET", "/api/me", { session: t.session })).body.account.grantLost).toBe(false);
  });
});

describe("Trakt grants", () => {
  it("rotates single-use refresh tokens once across concurrent callers", async () => {
    const t = await traktLogin();
    const id = (await accounts())[0];
    await db().query("UPDATE trakt_connections SET access_expires_at = now() - interval '1 minute'");
    const before = await traktRow(id);
    const [a, b] = await Promise.all([traktAccessToken(id), traktAccessToken(id)]);
    expect(a).toBe(b);
    expect(trakt.refreshes).toBe(1);
    const refresh = trakt.tokenBodies.find((x) => x.grant_type === "refresh_token")!;
    expect(Object.keys(refresh).sort()).toEqual(["client_id", "grant_type", "redirect_uri", "refresh_token"]);
    const oldGrant = JSON.parse(unseal(getConfig().tokenKey, before.grant_sealed!, `${id}:trakt`));
    expect(refresh.refresh_token).toBe(oldGrant.refresh);
    const after = JSON.parse(unseal(getConfig().tokenKey, (await traktRow(id)).grant_sealed!, `${id}:trakt`));
    expect(after.access).toBe(a);
    expect(after.refresh).not.toBe(oldGrant.refresh);
    expect(t.session).toBeTruthy();
  });

  it("marks only Trakt for reconnection after a rejected or ambiguous refresh", async () => {
    const { session, accountId } = await signIn();
    await link("trakt", session);
    await db().query("UPDATE trakt_connections SET access_expires_at = now() - interval '1 minute'");
    trakt.failToken.push("network");
    await expect(traktAccessToken(accountId)).rejects.toBeInstanceOf(TraktReconnectError);
    const row = await traktRow(accountId);
    expect(row.grant_lost).toBe(true);
    expect(row.grant_sealed).toBeNull();
    const acct = (await db().query<{ grant_lost: boolean; grant_sealed: string | null }>("SELECT grant_lost, grant_sealed FROM accounts WHERE id = $1", [accountId])).rows[0];
    expect(acct.grant_lost).toBe(false);
    expect(acct.grant_sealed).not.toBeNull();
    await expect(traktAccessToken(accountId)).rejects.toBeInstanceOf(TraktReconnectError);
    expect(trakt.refreshes).toBe(1);
  });
});

describe("deletion", () => {
  it("revokes both providers best-effort and cascades every owned row", async () => {
    const { session, accountId } = await signIn();
    const linked = await link("trakt", session);
    trakt.revoked.length = 0;
    const urls: string[] = [];
    const inner = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(String(input instanceof Request ? input.url : input));
      return inner(input, init);
    });
    const r = await call("DELETE", "/api/account", { session: linked.session });
    expect(r.status).toBe(200);
    expect(urls.some((u) => u.includes("/oauth2/revoke"))).toBe(true);
    expect(trakt.revoked).toHaveLength(1);
    for (const [table, col] of [["accounts", "id"], ["trakt_connections", "account_id"], ["sessions", "account_id"], ["passkeys", "account_id"], ["oauth_attempts", "link_account_id"]] as const) {
      expect((await db().query(`SELECT 1 FROM ${table} WHERE ${col} = $1`, [accountId])).rows).toHaveLength(0);
    }
  });
});
