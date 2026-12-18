// Native sign-in bridge: the system browser finishes the provider consent and ends at swipesort://auth?code=,
// and the app's web view redeems that code for a session or a link. Codes and tickets are random, stored
// hashed, single use and short-lived; link handoffs only complete in the session that asked for them.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { call, freshDb, ORIGIN, seedAccount, sessionFor, setCookieValue, signIn, stubProvider, stubTrakt, testEnv, type Stub, type TraktStub } from "./support";
import { db } from "@/server/db";
import { getConfig } from "@/server/config";
import { sha256, unseal } from "@/server/crypto";

const HC_ISS = "https://api.hardcover.app";
type ProviderName = "hardcover" | "trakt";
const BASE = { hardcover: "auth", trakt: "auth/trakt" } as const;
const CODE = /^swipesort:\/\/auth\?code=([A-Za-z0-9_-]{43})$/;

let hc: Stub;
let trakt: TraktStub;
beforeEach(async () => {
  vi.unstubAllGlobals();
  testEnv({ trakt: true });
  await freshDb();
  hc = stubProvider();
  trakt = stubTrakt();
});

async function dispatchGet(path: string, cookie?: string) {
  const { dispatch } = await import("@/server/routes");
  const [pathname] = path.split("?");
  return dispatch(new Request(`${ORIGIN}${path}`, { headers: cookie ? { cookie } : {} }), pathname.replace(/^\/api\//, "").split("/"));
}

/** The system browser: GET the native start URL with no cookies of ours. */
async function nativeStart(provider: ProviderName, query = "native=ios") {
  const res = await dispatchGet(`/api/${BASE[provider]}/start?${query}`);
  const location = res.headers.get("location") ?? "";
  const url = location.startsWith("http") ? new URL(location) : null;
  return { res, location, state: url?.searchParams.get("state") ?? "", binding: setCookieValue(res.headers, "bs_oauth") };
}

/** The provider redirects the system browser to our callback. */
async function nativeCallback(provider: ProviderName, state: string, binding: string | undefined, extra: Record<string, string> = {}) {
  const params: Record<string, string> = provider === "hardcover" ? { code: "c", state, iss: HC_ISS } : { code: "c", state };
  const res = await dispatchGet(`/api/${BASE[provider]}/callback?${new URLSearchParams({ ...params, ...extra })}`, binding != null ? `bs_oauth=${encodeURIComponent(binding)}` : undefined);
  return { res, location: res.headers.get("location") ?? "", session: setCookieValue(res.headers, "bs_session") };
}

/** Native login in the system browser; returns the code the app receives. */
async function nativeLogin(provider: ProviderName) {
  const { state, binding } = await nativeStart(provider);
  const cb = await nativeCallback(provider, state, binding);
  return { ...cb, code: CODE.exec(cb.location)?.[1] ?? "" };
}

/** The app's web view: POST /api/auth/handoff. */
async function handoff(code: unknown, opts: { session?: string; origin?: string | null; body?: string; contentType?: string } = {}) {
  const { dispatch } = await import("@/server/routes");
  const headers: Record<string, string> = { "content-type": opts.contentType ?? "application/json" };
  if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
  if (opts.session) headers.cookie = `bs_session=${opts.session}`;
  const res = await dispatch(new Request(`${ORIGIN}/api/auth/handoff`, { method: "POST", headers, body: opts.body ?? JSON.stringify({ code }) }), ["auth", "handoff"]);
  return { res, status: res.status, body: await res.json(), session: setCookieValue(res.headers, "bs_session") };
}

/** Signed-in web view asks to link a provider natively; returns the ticket URL. */
const nativeLinkStart = (provider: ProviderName, session: string) => call("POST", `/api/account/link/${provider}`, { session, body: { native: "ios" } });

/** The system browser opens the ticket, completes consent and returns to the app. */
async function nativeLink(provider: ProviderName, session: string) {
  const start = await nativeLinkStart(provider, session);
  expect(start.status).toBe(200);
  const ticketUrl = new URL(start.body.url);
  const opened = await dispatchGet(`${ticketUrl.pathname}${ticketUrl.search}`); // a different cookie jar: none at all
  const binding = setCookieValue(opened.headers, "bs_oauth");
  const state = new URL(opened.headers.get("location")!).searchParams.get("state")!;
  const cb = await nativeCallback(provider, state, binding);
  return { start, ticketUrl, opened, cb, code: CODE.exec(cb.location)?.[1] ?? "" };
}

const handoffs = async () => (await db().query<{ code_hash: string; intent: string; sealed: Uint8Array }>("SELECT code_hash, intent, sealed FROM auth_handoffs")).rows;
const accountRows = async () => (await db().query<{ id: string; username: string; hardcover_user_id: number | null; grant_sealed: string | null }>("SELECT id, username, hardcover_user_id, grant_sealed FROM accounts ORDER BY created_at")).rows;
const traktRows = async () => (await db().query<{ account_id: string; subject: string }>("SELECT account_id, subject FROM trakt_connections")).rows;
const me = async (session: string) => (await call("GET", "/api/me", { session })).body;

describe("native login", () => {
  it("records native on the attempt, never sets a session at the callback, and hands off a random code", async () => {
    const { res, state, binding } = await nativeStart("hardcover");
    expect(res.status).toBe(303);
    expect(binding).toBeTruthy();
    expect((await db().query("SELECT native FROM oauth_attempts WHERE state_hash = $1", [sha256(state)])).rows[0]).toEqual({ native: "ios" });
    const cb = await nativeCallback("hardcover", state, binding);
    expect(cb.res.status).toBe(303);
    expect(cb.location).toMatch(CODE);
    expect(cb.session).toBeUndefined();
    expect(cb.res.headers.getSetCookie().some((c) => c.startsWith("bs_session="))).toBe(false);
    expect(cb.res.headers.get("cache-control")).toBe("no-store");
    expect((await accountRows())).toHaveLength(0);
    expect((await db().query("SELECT 1 FROM oauth_attempts")).rows).toHaveLength(0);
  });

  it("stores only the code's hash and seals the identity and grant with the stored-grant encryption", async () => {
    const { code } = await nativeLogin("hardcover");
    const [row] = await handoffs();
    expect(row.code_hash).toBe(sha256(code));
    expect(row.intent).toBe("login");
    const stored = Buffer.from(row.sealed).toString("utf8");
    expect(stored).not.toContain(code);
    expect(stored).not.toMatch(/at-|rt-|reader/);
    const grant = JSON.parse(unseal(getConfig().tokenKey, stored, `handoff:login:${row.code_hash}`));
    expect(grant).toMatchObject({ subject: "42", username: "reader" });
    expect(grant.access).toMatch(/^at-/);
    // Bound to its row: moving the ciphertext to another code fails to open.
    expect(() => unseal(getConfig().tokenKey, stored, "handoff:login:other")).toThrow();
    const expires = (await db().query<{ s: number }>("SELECT extract(epoch FROM expires_at - now())::float AS s FROM auth_handoffs")).rows[0].s;
    expect(expires).toBeGreaterThan(50);
    expect(expires).toBeLessThanOrEqual(60);
    expect(new Set([(await nativeLogin("hardcover")).code, (await nativeLogin("hardcover")).code]).size).toBe(2);
  });

  it.each(["hardcover", "trakt"] as const)("%s: a fresh cookie jar redeems the code for a session on the same account the web flow produces", async (provider) => {
    const { code } = await nativeLogin(provider);
    expect(code).toBeTruthy();
    const r = await handoff(code);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ returnTo: "/" });
    expect(r.session).toBeTruthy();
    const setCookie = r.res.headers.getSetCookie().find((c) => c.startsWith("bs_session="))!;
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/SameSite=Lax/);
    expect(r.res.headers.get("cache-control")).toMatch(/no-store/);
    const native = await me(r.session!);
    expect(native.account.username).toBe(provider === "hardcover" ? "reader" : "watcher");
    expect(native.connections[provider]).toMatchObject({ state: "connected", connected: true });

    // The web flow for the same provider user lands on the very same account, and nothing is duplicated.
    const { startLogin, loginCallback } = await import("./support");
    const { state, binding } = await startLogin(provider);
    const web = await loginCallback(provider === "hardcover" ? { code: "c", state, iss: HC_ISS } : { code: "c", state }, binding, { provider });
    expect(web.location).toBe("/");
    expect((await me(web.session!)).account.id).toBe(native.account.id);
    expect(await accountRows()).toHaveLength(1);
    if (provider === "trakt") expect(await traktRows()).toHaveLength(1);
  });

  it("resolves an existing account by subject rather than creating a second one", async () => {
    const { session, accountId } = await signIn();
    const { code } = await nativeLogin("hardcover");
    const r = await handoff(code);
    expect((await me(r.session!)).account.id).toBe(accountId);
    expect(await accountRows()).toHaveLength(1);
    expect((await call("GET", "/api/me", { session })).status).toBe(200);
  });

  it("returns the web error destination for a disconnected identity", async () => {
    const { accountId } = await signIn();
    await db().query("UPDATE accounts SET hardcover_disconnected_at = now() WHERE id = $1", [accountId]);
    const { code } = await nativeLogin("hardcover");
    const r = await handoff(code);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ returnTo: "/?signin=disconnected" });
    expect(r.session).toBeUndefined();
  });

  it("returns to the app with an error instead of a session when consent fails", async () => {
    const a = await nativeStart("trakt");
    expect((await nativeCallback("trakt", a.state, a.binding, { error: "access_denied" })).location).toBe("swipesort://auth?error=denied");
    const b = await nativeStart("hardcover");
    expect((await nativeCallback("hardcover", b.state, b.binding, { error: "server_error" })).location).toBe("swipesort://auth?error=failed");
    const c = await nativeStart("hardcover");
    expect((await nativeCallback("hardcover", c.state, undefined)).location).toBe("swipesort://auth?error=expired");
    const d = await nativeStart("hardcover");
    expect((await nativeCallback("hardcover", d.state, "someone-elses-binding")).location).toBe("swipesort://auth?error=expired");
    const e = await nativeStart("trakt");
    await db().query("UPDATE oauth_attempts SET expires_at = now() - interval '1 minute'");
    expect((await nativeCallback("trakt", e.state, e.binding)).location).toBe("swipesort://auth?error=expired");
    const f = await nativeStart("hardcover");
    expect((await nativeCallback("trakt", f.state, f.binding)).location).toBe("swipesort://auth?error=failed");
    expect(await handoffs()).toHaveLength(0);
    expect(await accountRows()).toHaveLength(0);
  });

  it("reports an unconfigured provider to the app, and refuses unknown platforms", async () => {
    testEnv({ hardcover: false, trakt: false });
    expect((await nativeStart("trakt")).location).toBe("swipesort://auth?error=unavailable");
    testEnv({ trakt: true });
    expect((await dispatchGet("/api/auth/start?native=windows")).status).toBe(422);
    expect((await dispatchGet("/api/auth/trakt/start?native=")).status).toBe(422);
    expect((await db().query("SELECT 1 FROM oauth_attempts")).rows).toHaveLength(0);
  });

  it("accepts android and leaves web starts untouched", async () => {
    const a = await nativeStart("hardcover", "native=android");
    expect((await db().query("SELECT native FROM oauth_attempts WHERE state_hash = $1", [sha256(a.state)])).rows[0]).toEqual({ native: "android" });
    const web = await nativeStart("hardcover", "");
    expect((await db().query("SELECT native FROM oauth_attempts WHERE state_hash = $1", [sha256(web.state)])).rows[0]).toEqual({ native: null });
    const cb = await nativeCallback("hardcover", web.state, web.binding);
    expect(cb.location).toBe("/");
    expect(cb.session).toBeTruthy();
  });
});

describe("native URL scheme", () => {
  const env = (extra: Record<string, string> = {}) => ({ APP_ORIGIN: "https://swipesort.net", TOKEN_KEY: process.env.TOKEN_KEY, ...extra }) as unknown as NodeJS.ProcessEnv;
  it("follows APP_ORIGIN and can be overridden", () => {
    expect(getConfig(env()).nativeScheme).toBe("swipesort");
    expect(getConfig(env({ APP_ORIGIN: "https://staging.swipesort.net" })).nativeScheme).toBe("swipesort-staging");
    expect(getConfig(env({ NATIVE_URL_SCHEME: "SwipeSort-Dev" })).nativeScheme).toBe("swipesort-dev");
    expect(() => getConfig(env({ NATIVE_URL_SCHEME: "https" }))).toThrow(/NATIVE_URL_SCHEME/);
    expect(() => getConfig(env({ NATIVE_URL_SCHEME: "no spaces" }))).toThrow(/NATIVE_URL_SCHEME/);
  });

  it("is used in the callback redirect", async () => {
    process.env.NATIVE_URL_SCHEME = "swipesort-staging";
    const { resetConfigCache } = await import("@/server/config");
    resetConfigCache();
    try {
      const { state, binding } = await nativeStart("hardcover");
      expect((await nativeCallback("hardcover", state, binding)).location).toMatch(/^swipesort-staging:\/\/auth\?code=[A-Za-z0-9_-]{43}$/);
    } finally {
      delete process.env.NATIVE_URL_SCHEME;
      resetConfigCache();
    }
  });
});

describe("handoff refusals", () => {
  it("is single use: a replayed code is refused and creates nothing", async () => {
    const { code } = await nativeLogin("hardcover");
    expect((await handoff(code)).status).toBe(200);
    const sessions = (await db().query("SELECT 1 FROM sessions")).rows.length;
    const replay = await handoff(code);
    expect(replay.status).toBe(400);
    expect(replay.body.error).toBe("invalid_code");
    expect(replay.session).toBeUndefined();
    expect((await db().query("SELECT 1 FROM sessions")).rows).toHaveLength(sessions);
    expect(await handoffs()).toHaveLength(0);
  });

  it("refuses an expired code, deletes it and creates nothing", async () => {
    const { code } = await nativeLogin("hardcover");
    await db().query("UPDATE auth_handoffs SET expires_at = now() - interval '1 second'");
    const r = await handoff(code);
    expect(r.status).toBe(400);
    expect(r.session).toBeUndefined();
    expect(await handoffs()).toHaveLength(0);
    expect(await accountRows()).toHaveLength(0);
    expect((await db().query("SELECT 1 FROM sessions")).rows).toHaveLength(0);
  });

  it("refuses unknown codes without touching real ones", async () => {
    const { code } = await nativeLogin("hardcover");
    const r = await handoff("A".repeat(43));
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("invalid_code");
    expect(await handoffs()).toHaveLength(1);
    expect((await handoff(code)).status).toBe(200);
  });

  it("refuses malformed bodies", async () => {
    const { code } = await nativeLogin("hardcover");
    for (const body of ["", "{", "[]", "null", "{}", '{"code":1}', '{"code":""}', '{"code":"short"}', `{"code":"${code}","extra":1}`, `{"code":["${code}"]}`, `{"code":"${code}!"}`]) {
      const r = await handoff(undefined, { body });
      expect(r.status, body).toBe(422);
    }
    expect((await handoff(code, { contentType: "text/plain" })).status).toBe(415);
    expect(await handoffs()).toHaveLength(1);
    expect((await db().query("SELECT 1 FROM sessions")).rows).toHaveLength(0);
  });

  it("refuses cross-origin posts and leaves the code redeemable", async () => {
    const { code } = await nativeLogin("hardcover");
    const evil = await handoff(code, { origin: "https://evil.example" });
    expect(evil.status).toBe(403);
    expect(evil.session).toBeUndefined();
    const { dispatch } = await import("@/server/routes");
    const site = await dispatch(
      new Request(`${ORIGIN}/api/auth/handoff`, { method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "cross-site" }, body: JSON.stringify({ code }) }),
      ["auth", "handoff"],
    );
    expect(site.status).toBe(403);
    expect(await handoffs()).toHaveLength(1);
    expect((await accountRows())).toHaveLength(0);
    expect((await handoff(code)).status).toBe(200);
  });

  it("is rate limited", async () => {
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await handoff("B".repeat(43))).status;
    expect(last).toBe(429);
    const { code } = await nativeLogin("hardcover");
    expect((await handoff(code)).status).toBe(429);
    expect(await handoffs()).toHaveLength(1);
  });

  it("does not let a link ticket be redeemed as a sign-in code, or the reverse", async () => {
    const { session } = await signIn();
    const start = await nativeLinkStart("trakt", session);
    const ticket = new URL(start.body.url).searchParams.get("ticket")!;
    const asCode = await handoff(ticket, { session });
    expect(asCode.status).toBe(400);
    expect((await handoffs()).filter((h) => h.intent === "ticket")).toHaveLength(1);

    const { code } = await nativeLogin("trakt");
    const asTicket = await dispatchGet(`/api/auth/native/link?ticket=${code}`);
    expect(asTicket.headers.get("location")).toBe("swipesort://auth?error=expired");
    expect((await handoffs()).filter((h) => h.intent === "login")).toHaveLength(1);
  });

  it("clears out expired handoffs and tickets as new ones are made", async () => {
    await nativeLogin("hardcover");
    await db().query("UPDATE auth_handoffs SET expires_at = now() - interval '1 minute'");
    await nativeLogin("trakt");
    expect(await handoffs()).toHaveLength(1);
  });
});

describe("native link", () => {
  it("returns a one-time ticket URL bound to the account and session, without cookies or provider secrets", async () => {
    const { session, accountId } = await signIn();
    const start = await nativeLinkStart("trakt", session);
    expect(start.status).toBe(200);
    expect(start.headers.getSetCookie()).toEqual([]);
    const u = new URL(start.body.url);
    expect(u.origin + u.pathname).toBe(`${ORIGIN}/api/auth/native/link`);
    expect([...u.searchParams.keys()]).toEqual(["ticket"]);
    const ticket = u.searchParams.get("ticket")!;
    expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(start.body.url).not.toMatch(/state=|code_challenge|client_id|binding/);
    const [row] = await handoffs();
    expect(row.intent).toBe("ticket");
    expect(row.code_hash).toBe(sha256(ticket));
    const bound = (await db().query<{ link_account_id: string; link_session_hash: string; s: number }>("SELECT link_account_id, link_session_hash, extract(epoch FROM expires_at - now())::float AS s FROM auth_handoffs")).rows[0];
    expect(bound.link_account_id).toBe(accountId);
    expect(bound.link_session_hash).toBe(sha256(session));
    expect(bound.s).toBeGreaterThan(50);
    expect(bound.s).toBeLessThanOrEqual(60);
    expect(Buffer.from(row.sealed).toString("utf8")).not.toMatch(/auth\.trakt\.tv|state=/);
    expect((await db().query<{ native: string; link_account_id: string; link_session_hash: string }>("SELECT native, link_account_id, link_session_hash FROM oauth_attempts")).rows).toEqual([{ native: "ios", link_account_id: accountId, link_session_hash: sha256(session) }]);
  });

  it("opens in another cookie jar, sets that browser's binding and goes to the provider, once", async () => {
    const { session } = await signIn();
    const start = await nativeLinkStart("trakt", session);
    const ticketUrl = new URL(start.body.url);
    const opened = await dispatchGet(`${ticketUrl.pathname}${ticketUrl.search}`);
    expect(opened.status).toBe(303);
    const to = new URL(opened.headers.get("location")!);
    expect(to.origin + to.pathname).toBe("https://auth.trakt.tv/oauth/authorize");
    expect(setCookieValue(opened.headers, "bs_oauth")).toBeTruthy();
    expect(opened.headers.get("cache-control")).toBe("no-store");
    expect(await handoffs()).toHaveLength(0);
    const replay = await dispatchGet(`${ticketUrl.pathname}${ticketUrl.search}`);
    expect(replay.headers.get("location")).toBe("swipesort://auth?error=expired");
    expect(setCookieValue(replay.headers, "bs_oauth")).toBeUndefined();
  });

  it("refuses an expired, unknown or malformed ticket", async () => {
    const { session } = await signIn();
    const start = await nativeLinkStart("trakt", session);
    const ticket = new URL(start.body.url).searchParams.get("ticket")!;
    await db().query("UPDATE auth_handoffs SET expires_at = now() - interval '1 second'");
    for (const t of [ticket, "C".repeat(43), "short", ""]) {
      const r = await dispatchGet(`/api/auth/native/link?ticket=${t}`);
      expect(r.headers.get("location")).toBe("swipesort://auth?error=expired");
      expect(setCookieValue(r.headers, "bs_oauth")).toBeUndefined();
    }
    expect((await dispatchGet("/api/auth/native/link")).headers.get("location")).toBe("swipesort://auth?error=expired");
    expect(await handoffs()).toHaveLength(0);
  });

  it("requires a session and a recent sign-in to start, and rejects unknown platforms", async () => {
    const { session } = await signIn();
    expect((await call("POST", "/api/account/link/trakt", { body: { native: "ios" } })).status).toBe(401);
    expect((await call("POST", "/api/account/link/trakt", { session, body: { native: "windows" } })).status).toBe(422);
    const { ageSession } = await import("./support");
    await ageSession(session);
    expect((await call("POST", "/api/account/link/trakt", { session, body: { native: "ios" } })).status).toBe(403);
    expect(await handoffs()).toHaveLength(0);
  });

  it("links through the system browser and the original session, and rotates the session", async () => {
    const { session, accountId } = await signIn();
    const { cb, code } = await nativeLink("trakt", session);
    expect(cb.location).toMatch(CODE);
    expect(cb.session).toBeUndefined();
    expect(await traktRows()).toEqual([]);
    expect((await handoffs())[0].intent).toBe("link");
    const r = await handoff(code, { session });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ returnTo: "/account?linked=trakt" });
    expect(r.session).toBeTruthy();
    expect(r.session).not.toBe(session);
    expect((await call("GET", "/api/me", { session })).status).toBe(401);
    const body = await me(r.session!);
    expect(body.account.id).toBe(accountId);
    expect(body.connections.trakt).toMatchObject({ state: "connected", username: "watcher" });
    expect(body.connections.hardcover.state).toBe("connected");
    expect(await traktRows()).toEqual([{ account_id: accountId, subject: "trakt-uuid-1" }]);
    expect(await accountRows()).toHaveLength(1);
  });

  it("links Hardcover to a Trakt-first account the same way", async () => {
    const { startLogin, loginCallback } = await import("./support");
    const t = await startLogin("trakt");
    const web = await loginCallback({ code: "c", state: t.state }, t.binding, { provider: "trakt" });
    const { cb, code } = await nativeLink("hardcover", web.session!);
    expect(cb.location).toMatch(CODE);
    const r = await handoff(code, { session: web.session });
    expect(r.body).toEqual({ returnTo: "/account?linked=hardcover" });
    const body = await me(r.session!);
    expect(body.connections.hardcover).toMatchObject({ state: "connected", username: "reader" });
    expect(body.connections.trakt.state).toBe("connected");
    expect(hc.calls).toContain("Me");
  });

  it("refuses a handoff from another session, with no side effects and the code spent", async () => {
    const { session, accountId } = await signIn();
    const other = await seedAccount(db(), { hardcoverId: 99 });
    const otherSession = await sessionFor(db(), other);
    const { code } = await nativeLink("trakt", session);
    const wrong = await handoff(code, { session: otherSession });
    expect(wrong.status).toBe(403);
    expect(wrong.body.error).toBe("switched");
    expect(wrong.session).toBeUndefined();
    expect(await traktRows()).toEqual([]);
    expect((await call("GET", "/api/me", { session })).status).toBe(200);
    expect((await call("GET", "/api/me", { session: otherSession })).status).toBe(200);
    // Spent: not even the right session can use it afterwards.
    expect((await handoff(code, { session })).status).toBe(400);
    expect(await traktRows()).toEqual([]);
    expect(accountId).toBeTruthy();
  });

  it("refuses a link handoff with no session, or from a new session of the same account", async () => {
    const { session, accountId } = await signIn();
    const first = await nativeLink("trakt", session);
    expect((await handoff(first.code)).status).toBe(403);
    const second = await nativeLink("trakt", session);
    const sibling = await sessionFor(db(), accountId);
    expect((await handoff(second.code, { session: sibling })).status).toBe(403);
    expect(await traktRows()).toEqual([]);
  });

  it("refuses a link handoff once the starting session has ended", async () => {
    const { session } = await signIn();
    const { code } = await nativeLink("trakt", session);
    await call("POST", "/api/logout", { session });
    expect((await handoff(code, { session })).status).toBe(403);
    expect(await traktRows()).toEqual([]);
  });

  it("reports a taken identity through the web destination, without linking", async () => {
    const { startLogin, loginCallback } = await import("./support");
    const t = await startLogin("trakt");
    await loginCallback({ code: "c", state: t.state }, t.binding, { provider: "trakt" });
    const { session } = await signIn();
    const { code } = await nativeLink("trakt", session);
    const r = await handoff(code, { session });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ returnTo: "/account?link=taken&provider=trakt" });
    expect(r.session).toBeUndefined();
    expect((await call("GET", "/api/me", { session })).status).toBe(200);
    expect(await traktRows()).toHaveLength(1);
  });

  it("a ticket cannot complete without its own binding cookie", async () => {
    const { session } = await signIn();
    const start = await nativeLinkStart("trakt", session);
    const u = new URL(start.body.url);
    const opened = await dispatchGet(`${u.pathname}${u.search}`);
    const state = new URL(opened.headers.get("location")!).searchParams.get("state")!;
    const cb = await nativeCallback("trakt", state, undefined);
    expect(cb.location).toBe("swipesort://auth?error=expired");
    expect(await handoffs()).toHaveLength(0);
  });
});

describe("nothing secret in URLs", () => {
  it("the callback redirect carries only the code", async () => {
    const { location } = await nativeLogin("trakt");
    const u = new URL(location);
    expect([...u.searchParams.keys()]).toEqual(["code"]);
    expect(location).not.toMatch(/tat-|trt-|at-|rt-|watcher/);
  });
});
