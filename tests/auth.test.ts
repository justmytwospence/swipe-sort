import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { call, failTokenEndpoint, freshDb, legacyDb, loginCallback, ORIGIN, recordFetches, setCookieValue, signIn, startLogin, stubProvider, testEnv, type Stub } from "./support";
import { db } from "@/server/db";
import { availability, ConfigError, getConfig } from "@/server/config";
import { seal, sha256, unseal } from "@/server/crypto";
import { migrate } from "@/server/migrations";
import { dispatch } from "@/server/routes";
import { accessToken, ReconnectError } from "@/server/auth";
import { defaultConfig } from "@/domain/types";

const ISS = "https://api.hardcover.app";

let stub: Stub;
beforeEach(async () => {
  vi.unstubAllGlobals();
  testEnv();
  await freshDb();
  stub = stubProvider();
});

const account = async (id: string) =>
  (await db().query<{ grant_sealed: string | null; grant_lost: boolean; access_expires_at: string | null; hardcover_user_id: number }>("SELECT * FROM accounts WHERE id = $1", [id])).rows[0];
const expireAccess = (id: string) => db().query("UPDATE accounts SET access_expires_at = now() - interval '1 minute' WHERE id = $1", [id]);

describe("beginLogin", () => {
  it("redirects to the provider with PKCE, state and a binding cookie", async () => {
    const { res, location, state, binding } = await startLogin();
    expect(res.status).toBe(303);
    expect(location.origin + location.pathname).toBe("https://hardcover.app/oauth2/authorize");
    const q = location.searchParams;
    expect(q.get("response_type")).toBe("code");
    expect(q.get("client_id")).toBe("test-client");
    expect(q.get("redirect_uri")).toBe("http://localhost:3000/api/auth/callback");
    expect(q.get("scope")).toBe("read:me:content read:library read:lists read:catalog:data");
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(state).toBeTruthy();
    expect(binding).toBeTruthy();
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith("bs_oauth="))!;
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/");
  });
});

describe("saving a guest's ranking", () => {
  const start = async (to: string) => {
    const res = await dispatch(new Request(`${ORIGIN}/api/auth/start?return=${encodeURIComponent(to)}`), ["auth", "start"]);
    return { state: new URL(res.headers.get("location")!).searchParams.get("state")!, binding: setCookieValue(res.headers, "bs_oauth")! };
  };
  const returns = async () => (await db().query<{ return_to: string }>("SELECT return_to FROM oauth_attempts")).rows.map((r) => r.return_to);

  it("comes back to one fixed page; a template's own address is never stored", async () => {
    const { state, binding } = await start("/t/save");
    expect(await returns()).toEqual(["/t/save"]);
    expect((await loginCallback({ code: "x", state, iss: ISS }, binding)).location).toBe("/t/save");
    await start(`/t/${"a".repeat(43)}`);
    expect(await returns()).toEqual(["/"]);
  });

  it("comes back there when sign-in is cancelled, where the ranking still is", async () => {
    const save = await start("/t/save");
    expect((await loginCallback({ error: "access_denied", state: save.state }, save.binding)).location).toBe("/t/save?signin=denied");
    const home = await start("/library");
    expect((await loginCallback({ error: "access_denied", state: home.state }, home.binding)).location).toBe("/?signin=denied");
  });
});

describe("completeLogin", () => {
  it("creates the account and a session, sealing the grant", async () => {
    const { state, binding } = await startLogin();
    const r = await loginCallback({ code: "x", state, iss: ISS }, binding);
    expect(r.status).toBe(303);
    expect(r.location).toBe("/");
    expect(r.session).toBeTruthy();
    expect(stub.calls).toContain("token:authorization_code");
    expect(stub.calls).toContain("Me");
    const { rows } = await db().query<{ id: string; grant_sealed: string; hardcover_user_id: number }>("SELECT id, grant_sealed, hardcover_user_id FROM accounts");
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].hardcover_user_id)).toBe(42);
    const grant = JSON.parse(unseal(getConfig().tokenKey, rows[0].grant_sealed, rows[0].id));
    expect(grant.access).toMatch(/^at-/);
    expect(grant.refresh).toMatch(/^rt-/);
    expect(rows[0].grant_sealed).not.toContain(grant.access);
    expect(rows[0].grant_sealed).not.toContain(grant.refresh);
    const me = await call("GET", "/api/me", { session: r.session });
    expect(me.status).toBe(200);
    expect(me.body.account.username).toBe("reader");
    expect(me.body.account.grantLost).toBe(false);
  });

  it("requires the browser binding cookie", async () => {
    const a = await startLogin();
    expect((await loginCallback({ code: "x", state: a.state, iss: ISS })).location).toBe("/?signin=expired");
    const b = await startLogin();
    expect((await loginCallback({ code: "x", state: b.state, iss: ISS }, "not-the-binding")).location).toBe("/?signin=expired");
    expect(stub.calls).toEqual([]);
  });

  it("uses state once", async () => {
    const { state, binding } = await startLogin();
    expect((await loginCallback({ code: "x", state, iss: ISS }, binding)).location).toBe("/");
    const again = await loginCallback({ code: "x", state, iss: ISS }, binding);
    expect(again.location).toBe("/?signin=expired");
    expect(again.session).toBeUndefined();
  });

  it("refuses an expired attempt", async () => {
    const { state, binding } = await startLogin();
    await db().query("UPDATE oauth_attempts SET expires_at = now() - interval '1 minute'");
    expect((await loginCallback({ code: "x", state, iss: ISS }, binding)).location).toBe("/?signin=expired");
    expect(stub.calls).toEqual([]);
  });

  it("refuses an issuer mismatch", async () => {
    const { state, binding } = await startLogin();
    const r = await loginCallback({ code: "x", state, iss: "https://evil.example" }, binding);
    expect(r.location).toBe("/?signin=failed");
    expect(r.session).toBeUndefined();
    expect(stub.calls).toEqual([]);
    expect((await db().query("SELECT 1 FROM accounts")).rows).toHaveLength(0);
  });

  it("reports a denied authorization", async () => {
    const { state, binding } = await startLogin();
    const r = await loginCallback({ error: "access_denied", state }, binding);
    expect(r.location).toBe("/?signin=denied");
    expect((await db().query("SELECT 1 FROM oauth_attempts")).rows).toHaveLength(0);
  });
});

describe("accessToken", () => {
  it("refreshes an expired access token once and stores the rotated grant", async () => {
    const { session, accountId } = await signIn();
    const before = await account(accountId);
    await expireAccess(accountId);
    const r = await call("POST", "/api/sync", { session, body: { action: "start" } });
    expect(r.status).toBe(200);
    expect(stub.refreshes).toBe(1);
    const after = await account(accountId);
    expect(after.grant_sealed).not.toBe(before.grant_sealed);
    expect(Date.parse(after.access_expires_at!)).toBeGreaterThan(Date.now() + 60_000);
    // Fresh again: no further refresh.
    await call("POST", "/api/sync", { session, body: { action: "start" } });
    expect(stub.refreshes).toBe(1);
  });

  it("single-flights concurrent refreshes", async () => {
    const { accountId } = await signIn();
    await expireAccess(accountId);
    const [a, b] = await Promise.all([accessToken(accountId), accessToken(accountId)]);
    expect(stub.refreshes).toBe(1);
    expect(a).toBe(b);
    const grant = JSON.parse(unseal(getConfig().tokenKey, (await account(accountId)).grant_sealed!, accountId));
    expect(grant.access).toBe(a);
  });

  it("marks the grant lost after an ambiguous refresh failure and never retries it", async () => {
    const { session, accountId } = await signIn();
    const created = await call("POST", "/api/shelves", { session, body: { name: "Mine", question: "Which book did you like more?", config: defaultConfig() } });
    expect(created.status).toBe(201);
    const shelvesBefore = (await db().query("SELECT id, revision FROM shelves WHERE account_id = $1 ORDER BY id", [accountId])).rows;
    await expireAccess(accountId);
    failTokenEndpoint();
    await expect(accessToken(accountId)).rejects.toBeInstanceOf(ReconnectError);
    const a = await account(accountId);
    expect(a.grant_lost).toBe(true);
    expect(a.grant_sealed).toBeNull();
    await expect(accessToken(accountId)).rejects.toBeInstanceOf(ReconnectError);
    expect((await db().query("SELECT id, revision FROM shelves WHERE account_id = $1 ORDER BY id", [accountId])).rows).toEqual(shelvesBefore);
    const me = await call("GET", "/api/me", { session });
    expect(me.body.account.grantLost).toBe(true);
    const sync = await call("POST", "/api/sync", { session, body: { action: "start" } });
    expect(sync.status).toBe(401);
    expect(sync.body.error).toBe("reconnect");
  });
});

describe("sessions", () => {
  it("rejects an expired session", async () => {
    const { session } = await signIn();
    expect((await call("GET", "/api/me", { session })).status).toBe(200);
    await db().query("UPDATE sessions SET expires_at = now() - interval '1 minute'");
    expect((await call("GET", "/api/me", { session })).status).toBe(401);
  });

  it("ignores a malformed unrelated cookie", async () => {
    const { session } = await signIn();
    const { dispatch } = await import("@/server/routes");
    const res = await dispatch(new Request(`${ORIGIN}/api/me`, { headers: { cookie: `other=%E0%A4%A; bs_session=${session}` } }), ["me"]);
    expect(res.status).toBe(200);
  });

  it("logout deletes the session", async () => {
    const { session } = await signIn();
    const r = await call("POST", "/api/logout", { session });
    expect(r.status).toBe(200);
    expect(r.headers.getSetCookie().some((c) => c.startsWith("bs_session=;") && c.includes("Max-Age=0"))).toBe(true);
    expect((await db().query("SELECT 1 FROM sessions")).rows).toHaveLength(0);
    expect((await call("GET", "/api/me", { session })).status).toBe(401);
  });

  it("deleting the account removes everything and revokes the grant", async () => {
    const { session, accountId } = await signIn();
    await call("POST", "/api/shelves", { session, body: { name: "Mine", question: "Which book did you like more?", config: defaultConfig() } });
    const urls = recordFetches();
    const r = await call("DELETE", "/api/account", { session });
    expect(r.status).toBe(200);
    expect(urls.some((u) => u.includes("/oauth2/revoke"))).toBe(true);
    for (const table of ["accounts", "sessions", "shelves"]) {
      expect((await db().query(`SELECT 1 FROM ${table} WHERE ${table === "accounts" ? "id" : "account_id"} = $1`, [accountId])).rows).toHaveLength(0);
    }
    expect((await call("GET", "/api/me", { session })).status).toBe(401);
  });
});

describe("display name", () => {
  it("updates only the signed-in account without changing its identity or revision, and clears the override", async () => {
    const { session, accountId } = await signIn();
    const otherId = randomUUID();
    await db().query("INSERT INTO accounts(id, username, display_name) VALUES ($1, 'other', 'Other name')", [otherId]);
    const before = (await call("GET", "/api/me", { session })).body.account;
    expect(before.displayName).toBeNull();
    await db().query("UPDATE sessions SET created_at = now() - interval '1 day' WHERE account_id = $1", [accountId]);
    const saved = await call("PATCH", "/api/account", { session, body: { displayName: "  My name  " } });
    expect(saved.status).toBe(200);
    expect(saved.headers.get("cache-control")).toBe("private, no-store");
    expect(saved.body).toEqual({ displayName: "My name" });
    const after = (await call("GET", "/api/me", { session })).body.account;
    expect(after).toMatchObject({ displayName: "My name", username: before.username, libraryRevision: before.libraryRevision });
    expect((await db().query("SELECT username, display_name FROM accounts WHERE id = $1", [otherId])).rows[0]).toEqual({ username: "other", display_name: "Other name" });
    expect((await call("PATCH", "/api/account", { session, body: { displayName: null } })).body).toEqual({ displayName: null });
    expect((await call("GET", "/api/me", { session })).body.account.displayName).toBeNull();
  });

  it("rejects invalid writes and enforces authentication and origin", async () => {
    const { session } = await signIn();
    for (const value of ["", "   ", "a".repeat(61), "😀".repeat(31), "\nName", "Name\u0085", "Name\u202e", "Name\u2066", 42]) {
      expect((await call("PATCH", "/api/account", { session, body: { displayName: value } })).status).toBe(422);
    }
    for (const value of [{}, { displayName: "Name", extra: true }]) {
      expect((await call("PATCH", "/api/account", { session, body: value })).status).toBe(422);
    }
    expect((await call("PATCH", "/api/account", { session, origin: "https://evil.example", body: { displayName: "Name" } })).status).toBe(403);
    expect((await call("PATCH", "/api/account", { body: { displayName: "Name" } })).status).toBe(401);
    expect((await call("PATCH", "/api/account", { session, body: { displayName: "😀".repeat(30) } })).status).toBe(200);
  });
});

describe("handedness", () => {
  it("defaults to right, saves left or right for the signed-in account only, independently of the name", async () => {
    const { session } = await signIn();
    const otherId = randomUUID();
    await db().query("INSERT INTO accounts(id, username) VALUES ($1, 'other-hand')", [otherId]);
    expect((await call("GET", "/api/me", { session })).body.account.handedness).toBe("right");
    await call("PATCH", "/api/account", { session, body: { displayName: "Named" } });
    const saved = await call("PATCH", "/api/account", { session, body: { handedness: "left" } });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ handedness: "left" });
    expect((await call("GET", "/api/me", { session })).body.account).toMatchObject({ handedness: "left", displayName: "Named" });
    expect((await db().query("SELECT handedness FROM accounts WHERE id = $1", [otherId])).rows[0].handedness).toBe("right");
    await call("PATCH", "/api/account", { session, body: { displayName: null } });
    expect((await call("GET", "/api/me", { session })).body.account).toMatchObject({ handedness: "left", displayName: null });
  });

  it("rejects anything but left or right, and a write that mixes it with the name", async () => {
    const { session } = await signIn();
    for (const body of [{ handedness: "both" }, { handedness: null }, { handedness: "left", displayName: "x" }, { handedness: "left", extra: 1 }]) {
      expect((await call("PATCH", "/api/account", { session, body })).status).toBe(422);
    }
    expect((await call("PATCH", "/api/account", { body: { handedness: "left" } })).status).toBe(401);
  });
});

describe("request guards", () => {
  it("refuses cross-origin writes", async () => {
    const { session } = await signIn();
    const r = await call("POST", "/api/shelves", { session, origin: "https://evil.example", body: { name: "x", question: "Which book?", config: defaultConfig() } });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe("origin");
    expect((await call("POST", "/api/logout", { session, origin: "https://evil.example" })).status).toBe(403);
    expect((await call("GET", "/api/me", { session })).status).toBe(200);
  });

  it("requires a JSON content type", async () => {
    const { session } = await signIn();
    const { dispatch } = await import("@/server/routes");
    const req = new Request(`${ORIGIN}/api/sync`, { method: "POST", headers: { cookie: `bs_session=${session}`, origin: ORIGIN, "content-type": "text/plain" }, body: JSON.stringify({ action: "start" }) });
    const res = await dispatch(req, ["sync"]);
    expect(res.status).toBe(415);
    expect((await res.json()).error).toBe("content_type");
  });
});

describe("upgrade to SwipeSort accounts (002)", () => {
  it("keeps the owner id, session, grant, piles and events of a populated 001 database", async () => {
    const database = await legacyDb();
    const id = randomUUID();
    const sealed = seal(getConfig().tokenKey, JSON.stringify({ access: "at-old", refresh: "rt-old" }), id);
    await database.query(
      "INSERT INTO accounts(id, hardcover_user_id, username, grant_sealed, access_expires_at, library_revision, last_synced_at) VALUES ($1, 42, 'reader', $2, now() + interval '1 hour', 3, now())",
      [id, sealed],
    );
    const token = randomBytes(32).toString("base64url");
    await database.query("INSERT INTO sessions(token_hash, account_id, expires_at, created_at) VALUES ($1, $2, now() + interval '20 days', now() - interval '3 days')", [sha256(token), id]);
    const shelf = randomUUID();
    await database.query("INSERT INTO shelves(id, account_id, name, question, config) VALUES ($1, $2, 'Mine', 'Which book did you like more?', $3)", [shelf, id, JSON.stringify(defaultConfig())]);
    await database.query("INSERT INTO events(account_id, shelf_id, seq, action_id, payload) VALUES ($1, $2, 1, $3, $4)", [id, shelf, randomUUID(), JSON.stringify({ t: "undo" })]);

    expect(await migrate(database)).toContain("002_swipesort.sql");

    const me = await call("GET", "/api/me", { session: token });
    expect(me.status).toBe(200);
    expect(me.body.account).toMatchObject({ id, username: "reader", displayName: null, grantLost: false, libraryRevision: 3, recentAuth: false });
    expect(me.body.connections.hardcover).toMatchObject({ state: "connected", username: "reader" });
    expect(me.body.passkeys).toEqual([]);
    const row = (await db().query<{ grant_sealed: string; hardcover_username: string }>("SELECT grant_sealed, hardcover_username FROM accounts WHERE id = $1", [id])).rows[0];
    expect(JSON.parse(unseal(getConfig().tokenKey, row.grant_sealed, id))).toEqual({ access: "at-old", refresh: "rt-old" });
    expect(row.hardcover_username).toBe("reader");
    expect((await db().query("SELECT 1 FROM events WHERE account_id = $1", [id])).rows).toHaveLength(1);
    expect((await call("GET", "/api/shelves", { session: token })).body.shelves.map((s: { id: string }) => s.id)).toEqual([shelf]);
    // Signing in with the same Hardcover user lands on the same account.
    const { state, binding } = await startLogin();
    const r = await loginCallback({ code: "x", state, iss: ISS }, binding);
    expect((await call("GET", "/api/me", { session: r.session })).body.account.id).toBe(id);
    expect((await db().query("SELECT 1 FROM accounts")).rows).toHaveLength(1);
  });
});

describe("config", () => {
  const base = () => ({ APP_ORIGIN: ORIGIN, TOKEN_KEY: randomBytes(32).toString("base64") }) as unknown as NodeJS.ProcessEnv;

  it("runs with only APP_ORIGIN and TOKEN_KEY, providers off", () => {
    const cfg = getConfig(base());
    expect(cfg.hardcover).toBeNull();
    expect(cfg.trakt).toBeNull();
    expect(() => getConfig({ APP_ORIGIN: ORIGIN } as unknown as NodeJS.ProcessEnv)).toThrow(ConfigError);
  });

  it("validates the Hardcover id and secret as a pair and accepts an optional Trakt client id", () => {
    expect(() => getConfig({ ...base(), HARDCOVER_CLIENT_ID: "x" })).toThrow(/together/);
    expect(() => getConfig({ ...base(), HARDCOVER_CLIENT_SECRET: "x" })).toThrow(/together/);
    const cfg = getConfig({ ...base(), HARDCOVER_CLIENT_ID: "x", HARDCOVER_CLIENT_SECRET: "y", TRAKT_CLIENT_ID: "b".repeat(64) });
    expect(cfg.hardcover).toEqual({ clientId: "x", clientSecret: "y" });
    expect(cfg.trakt).toEqual({ clientId: "b".repeat(64) });
    expect(cfg.traktApi.token).toBe("https://auth.trakt.tv/oauth/token");
    expect(() => getConfig({ ...base(), TRAKT_CLIENT_ID: "has spaces in it!" })).toThrow(/TRAKT_CLIENT_ID/);
  });

  describe("Trakt client id", () => {
    // Synthetic ids only: the shape of a current Trakt Client ID (mixed case, 43 characters) and the legacy 64 hex.
    const MIXED = "Zq3_Lm9-Xv2Pk7Rt4Wb8Nc1Hd6Fg0Js5Ya2Ue9Io3Kp";
    const LEGACY = "0123456789abcdef".repeat(4);
    const trakt = (id: string | undefined) => getConfig({ ...base(), ...(id === undefined ? {} : { TRAKT_CLIENT_ID: id }) }).trakt;

    it("accepts a mixed-case 43-character id exactly as written", () => {
      expect(MIXED).toHaveLength(43);
      expect(trakt(MIXED)).toEqual({ clientId: MIXED });
    });

    it("still accepts a legacy 64-character hex id", () => {
      expect(LEGACY).toMatch(/^[0-9a-f]{64}$/);
      expect(trakt(LEGACY)).toEqual({ clientId: LEGACY });
    });

    it("leaves Trakt off when the id is missing or blank", () => {
      expect(trakt(undefined)).toBeNull();
      expect(trakt("")).toBeNull();
      expect(trakt("  \n")).toBeNull();
    });

    it("trims surrounding whitespace but rejects whitespace inside the id", () => {
      expect(trakt(`  ${MIXED}\r\n`)).toEqual({ clientId: MIXED });
      for (const bad of [`${MIXED.slice(0, 20)} ${MIXED.slice(20)}`, `${MIXED.slice(0, 20)}\t${MIXED.slice(20)}`, `${MIXED.slice(0, 20)}\n${MIXED.slice(20)}`])
        expect(() => trakt(bad)).toThrow(/TRAKT_CLIENT_ID/);
    });

    it("rejects invalid characters and lengths outside 16 to 128", () => {
      for (const bad of [`${MIXED}!`, `${MIXED}.x`, `${MIXED.slice(0, 30)}/${MIXED.slice(31)}`, `${MIXED.slice(0, 30)}é${MIXED.slice(31)}`, "a".repeat(15), "a".repeat(129)])
        expect(() => trakt(bad)).toThrow(/TRAKT_CLIENT_ID/);
      expect(trakt("a".repeat(16))).toEqual({ clientId: "a".repeat(16) });
      expect(trakt("a".repeat(128))).toEqual({ clientId: "a".repeat(128) });
    });
  });

  it("allows the Trakt test override only in development test mode on loopback", () => {
    const dev = { ...base(), NODE_ENV: "development", BOOKSWIPE_TEST_MODE: "1" } as NodeJS.ProcessEnv;
    expect(getConfig({ ...dev, BOOKSWIPE_TEST_TRAKT: "http://127.0.0.1:9999" }).traktApi).toMatchObject({ token: "http://127.0.0.1:9999/oauth/token", api: "http://127.0.0.1:9999" });
    expect(() => getConfig({ ...dev, BOOKSWIPE_TEST_TRAKT: "https://example.com" })).toThrow(ConfigError);
    expect(() => getConfig({ ...base(), NODE_ENV: "production", BOOKSWIPE_TEST_MODE: "1", BOOKSWIPE_TEST_TRAKT: "http://127.0.0.1:9999" } as NodeJS.ProcessEnv)).toThrow(ConfigError);
    expect(() => getConfig({ ...base(), NODE_ENV: "production", BOOKSWIPE_TEST_PROVIDER: "http://127.0.0.1:9999" } as NodeJS.ProcessEnv)).toThrow(ConfigError);
  });

  it("reports availability without exposing settings", () => {
    expect(availability()).toEqual({ hardcover: true, trakt: false });
  });
});
