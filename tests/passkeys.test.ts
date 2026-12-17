// Passkeys as independent sign-in methods. The SimpleWebAuthn verifiers are mocked at the module
// boundary (a real browser ceremony is checked separately); option generation is the real library.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
import { ageSession, call, freshDb, ORIGIN, seedAccount, sessionFor, setCookieValue, testEnv } from "./support";
import { db } from "@/server/db";

vi.mock("@simplewebauthn/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@simplewebauthn/server")>();
  return { ...actual, verifyRegistrationResponse: vi.fn(), verifyAuthenticationResponse: vi.fn() };
});

vi.mock("@simplewebauthn/browser", () => ({
  browserSupportsWebAuthn: () => true,
  startRegistration: vi.fn(),
  startAuthentication: vi.fn(),
}));

const verifyReg = vi.mocked(verifyRegistrationResponse);
const verifyAuth = vi.mocked(verifyAuthenticationResponse);

beforeEach(async () => {
  vi.unstubAllGlobals();
  testEnv();
  await freshDb();
  verifyReg.mockReset();
  verifyAuth.mockReset();
});

const handleOf = (uuid: string) => Buffer.from(uuid.replace(/-/g, ""), "hex").toString("base64url");

/** POST/DELETE a passkey route with optional session and challenge-binding cookies. */
async function pk(method: string, path: string, o: { session?: string; binding?: string; body?: unknown; origin?: string } = {}) {
  const { dispatch } = await import("@/server/routes");
  const cookie = [o.session ? `bs_session=${o.session}` : "", o.binding ? `bs_passkey=${encodeURIComponent(o.binding)}` : ""].filter(Boolean).join("; ");
  const headers: Record<string, string> = { origin: o.origin ?? ORIGIN };
  if (cookie) headers.cookie = cookie;
  if (o.body !== undefined) headers["content-type"] = "application/json";
  const req = new Request(`${ORIGIN}${path}`, { method, headers, body: o.body !== undefined ? JSON.stringify(o.body) : undefined });
  const res = await dispatch(req, path.replace(/^\/api\//, "").split("/"));
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, binding: setCookieValue(res.headers, "bs_passkey"), session: setCookieValue(res.headers, "bs_session") };
}

const regResponse = (id: string) => ({ id, rawId: id, type: "public-key", response: { clientDataJSON: "e30", attestationObject: "AA" }, clientExtensionResults: {} });
const authResponse = (id: string, userHandle: string) => ({
  id,
  rawId: id,
  type: "public-key",
  response: { clientDataJSON: "e30", authenticatorData: "AA", signature: "AA", userHandle },
  clientExtensionResults: {},
});

function registers(id: string, counter = 0) {
  verifyReg.mockResolvedValueOnce({
    verified: true,
    registrationInfo: { credential: { id, publicKey: new Uint8Array([1, 2, 3, 4]), counter, transports: ["internal", "hybrid"] } },
  } as unknown as Awaited<ReturnType<typeof verifyRegistrationResponse>>);
}
function authenticates(id: string, newCounter = 0) {
  verifyAuth.mockResolvedValueOnce({ verified: true, authenticationInfo: { credentialID: id, newCounter } } as unknown as Awaited<ReturnType<typeof verifyAuthenticationResponse>>);
}

/** Create a passkey account; returns its id, session and credential id. */
async function createAccount(credId = `cred-${Math.random().toString(36).slice(2)}`) {
  const o = await pk("POST", "/api/passkeys/create/options", { body: {} });
  registers(credId);
  const v = await pk("POST", "/api/passkeys/create/verify", { binding: o.binding, body: { response: regResponse(credId) } });
  if (v.status !== 201) throw new Error(`create failed: ${v.status} ${JSON.stringify(v.body)}`);
  const { rows } = await db().query<{ account_id: string }>("SELECT account_id FROM passkeys WHERE credential_id = $1", [credId]);
  return { accountId: rows[0].account_id, session: v.session!, credId };
}

const count = async (table: string) => Number((await db().query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n);

describe("create", () => {
  it("offers discoverable, user-verified registration under the SwipeSort RP with an opaque handle and no email", async () => {
    const o = await pk("POST", "/api/passkeys/create/options", { body: {} });
    expect(o.status).toBe(200);
    expect(o.binding).toBeTruthy();
    const opts = o.body.options;
    expect(opts.rp).toEqual({ name: "SwipeSort", id: "localhost" });
    expect(opts.authenticatorSelection).toMatchObject({ residentKey: "required", requireResidentKey: true, userVerification: "required" });
    expect(opts.attestation).toBe("none");
    expect(opts.user.name).toMatch(/^Reader [A-Z0-9]{6}$/);
    expect(Buffer.from(opts.user.id, "base64url")).toHaveLength(16);
    expect(JSON.stringify(opts)).not.toMatch(/@/);
    // The challenge is stored hashed against the cookie, never by the raw binding value.
    const { rows } = await db().query<{ binding_hash: string; purpose: string; account_id: string | null }>("SELECT binding_hash, purpose, account_id FROM passkey_challenges");
    expect(rows).toHaveLength(1);
    expect(rows[0].binding_hash).not.toBe(o.binding);
    expect(rows[0]).toMatchObject({ purpose: "create", account_id: null });
    expect(await count("accounts")).toBe(0);
  });

  it("creates the account only after a verified registration, with a session and the passkey", async () => {
    const o = await pk("POST", "/api/passkeys/create/options", { body: {} });
    registers("cred-a");
    const v = await pk("POST", "/api/passkeys/create/verify", { binding: o.binding, body: { response: regResponse("cred-a") } });
    expect(v.status).toBe(201);
    expect(v.session).toBeTruthy();
    expect(verifyReg.mock.calls[0][0]).toMatchObject({ expectedOrigin: ORIGIN, expectedRPID: "localhost", requireUserVerification: true, expectedChallenge: o.body.options.challenge });
    const { rows } = await db().query<{ id: string; username: string; hardcover_user_id: unknown }>("SELECT id, username, hardcover_user_id FROM accounts");
    expect(rows).toHaveLength(1);
    expect(rows[0].hardcover_user_id).toBeNull();
    expect(handleOf(rows[0].id)).toBe(o.body.options.user.id);
    expect(rows[0].username).toBe(o.body.options.user.name);
    const me = await call("GET", "/api/me", { session: v.session });
    expect(me.status).toBe(200);
    expect(me.body.account.id).toBe(rows[0].id);
    expect(me.body.passkeys).toHaveLength(1);
    expect(me.body.passkeys[0].id).not.toContain("cred-a");
    expect(me.body.connections.hardcover.state).toBe("none");
    expect(me.body.account.grantLost).toBe(false);
  });

  it("creates nothing when verification fails", async () => {
    const o = await pk("POST", "/api/passkeys/create/options", { body: {} });
    verifyReg.mockResolvedValueOnce({ verified: false } as Awaited<ReturnType<typeof verifyRegistrationResponse>>);
    const v = await pk("POST", "/api/passkeys/create/verify", { binding: o.binding, body: { response: regResponse("cred-x") } });
    expect(v.status).toBe(400);
    expect(v.body.error).toBe("passkey_failed");
    expect(await count("accounts")).toBe(0);
    verifyReg.mockRejectedValueOnce(new Error("bad attestation"));
    const o2 = await pk("POST", "/api/passkeys/create/options", { body: {} });
    expect((await pk("POST", "/api/passkeys/create/verify", { binding: o2.binding, body: { response: regResponse("cred-x") } })).body.error).toBe("passkey_failed");
    expect(await count("accounts")).toBe(0);
  });

  it("refuses a credential id that is already registered", async () => {
    await createAccount("cred-dup");
    const o = await pk("POST", "/api/passkeys/create/options", { body: {} });
    registers("cred-dup");
    const v = await pk("POST", "/api/passkeys/create/verify", { binding: o.binding, body: { response: regResponse("cred-dup") } });
    expect(v.status).toBe(409);
    expect(v.body.error).toBe("passkey_exists");
    expect(await count("accounts")).toBe(1);
  });
});

describe("challenges", () => {
  it("rejects an expired challenge without verifying", async () => {
    const o = await pk("POST", "/api/passkeys/create/options", { body: {} });
    await db().query("UPDATE passkey_challenges SET expires_at = now() - interval '1 minute'");
    const v = await pk("POST", "/api/passkeys/create/verify", { binding: o.binding, body: { response: regResponse("c1") } });
    expect(v.status).toBe(400);
    expect(v.body.error).toBe("passkey_expired");
    expect(verifyReg).not.toHaveBeenCalled();
  });

  it("consumes a challenge once, even when replayed with a valid response", async () => {
    const o = await pk("POST", "/api/passkeys/create/options", { body: {} });
    registers("c2");
    expect((await pk("POST", "/api/passkeys/create/verify", { binding: o.binding, body: { response: regResponse("c2") } })).status).toBe(201);
    registers("c3");
    const again = await pk("POST", "/api/passkeys/create/verify", { binding: o.binding, body: { response: regResponse("c3") } });
    expect(again.body.error).toBe("passkey_expired");
    expect(await count("accounts")).toBe(1);
  });

  it("binds the challenge to the cookie and the purpose", async () => {
    const o = await pk("POST", "/api/passkeys/login/options", { body: {} });
    const wrongPurpose = await pk("POST", "/api/passkeys/create/verify", { binding: o.binding, body: { response: regResponse("c4") } });
    expect(wrongPurpose.body.error).toBe("passkey_expired");
    const noCookie = await pk("POST", "/api/passkeys/create/verify", { body: { response: regResponse("c4") } });
    expect(noCookie.body.error).toBe("passkey_expired");
    expect(verifyReg).not.toHaveBeenCalled();
  });

  it("refuses cross-origin requests", async () => {
    expect((await pk("POST", "/api/passkeys/create/options", { body: {}, origin: "https://evil.example" })).status).toBe(403);
    const o = await pk("POST", "/api/passkeys/create/options", { body: {} });
    const v = await pk("POST", "/api/passkeys/create/verify", { binding: o.binding, origin: "https://evil.example", body: { response: regResponse("c5") } });
    expect(v.status).toBe(403);
    expect(await count("accounts")).toBe(0);
  });

  it("404s an unknown purpose", async () => {
    expect((await pk("POST", "/api/passkeys/recover/options", { body: {} })).status).toBe(404);
  });
});

describe("login", () => {
  it("signs in with a discoverable credential and moves the counter forward", async () => {
    const { accountId, credId } = await createAccount();
    const o = await pk("POST", "/api/passkeys/login/options", { body: {} });
    expect(o.body.options.userVerification).toBe("required");
    expect(o.body.options.allowCredentials ?? []).toEqual([]);
    authenticates(credId, 7);
    const v = await pk("POST", "/api/passkeys/login/verify", { binding: o.binding, body: { response: authResponse(credId, handleOf(accountId)) } });
    expect(v.status).toBe(200);
    expect(v.session).toBeTruthy();
    expect(verifyAuth.mock.calls[0][0]).toMatchObject({ expectedOrigin: ORIGIN, expectedRPID: "localhost", requireUserVerification: true, credential: { id: credId, counter: 0 } });
    const row = (await db().query<{ counter: string; last_used_at: string | null }>("SELECT counter, last_used_at FROM passkeys")).rows[0];
    expect(Number(row.counter)).toBe(7);
    expect(row.last_used_at).not.toBeNull();
    expect((await call("GET", "/api/me", { session: v.session })).body.account.id).toBe(accountId);
  });

  it("does not sign up an unknown passkey", async () => {
    await createAccount();
    const o = await pk("POST", "/api/passkeys/login/options", { body: {} });
    const v = await pk("POST", "/api/passkeys/login/verify", { binding: o.binding, body: { response: authResponse("nope", handleOf(crypto.randomUUID())) } });
    expect(v.status).toBe(400);
    expect(v.body.error).toBe("passkey_unknown");
    expect(await count("accounts")).toBe(1);
    expect(verifyAuth).not.toHaveBeenCalled();
  });

  it("rejects a credential whose user handle names another account", async () => {
    const a = await createAccount();
    const b = await createAccount();
    const o = await pk("POST", "/api/passkeys/login/options", { body: {} });
    const v = await pk("POST", "/api/passkeys/login/verify", { binding: o.binding, body: { response: authResponse(a.credId, handleOf(b.accountId)) } });
    expect(v.status).toBe(400);
    expect(v.body.error).toBe("passkey_failed");
    expect(v.session).toBeUndefined();
    expect(verifyAuth).not.toHaveBeenCalled();
  });

  it("rejects a counter that did not advance", async () => {
    const { accountId, credId } = await createAccount();
    await db().query("UPDATE passkeys SET counter = 5");
    const o = await pk("POST", "/api/passkeys/login/options", { body: {} });
    authenticates(credId, 5);
    const v = await pk("POST", "/api/passkeys/login/verify", { binding: o.binding, body: { response: authResponse(credId, handleOf(accountId)) } });
    expect(v.status).toBe(400);
    expect(v.session).toBeUndefined();
    expect(Number((await db().query<{ counter: string }>("SELECT counter FROM passkeys")).rows[0].counter)).toBe(5);
  });

  it("rejects a failed assertion", async () => {
    const { accountId, credId } = await createAccount();
    const o = await pk("POST", "/api/passkeys/login/options", { body: {} });
    verifyAuth.mockRejectedValueOnce(new Error("Unexpected authentication response origin"));
    const v = await pk("POST", "/api/passkeys/login/verify", { binding: o.binding, body: { response: authResponse(credId, handleOf(accountId)) } });
    expect(v.status).toBe(400);
    expect(v.body.error).toBe("passkey_failed");
  });
});

describe("add and remove", () => {
  it("adds a passkey to a signed-in Hardcover account bound to its session", async () => {
    const owner = await seedAccount(db());
    const session = await sessionFor(db(), owner);
    const o = await pk("POST", "/api/passkeys/add/options", { session, body: {} });
    expect(o.status).toBe(200);
    expect(Buffer.from(o.body.options.user.id, "base64url").toString("hex")).toBe(owner.replace(/-/g, ""));
    registers("cred-add");
    const v = await pk("POST", "/api/passkeys/add/verify", { session, binding: o.binding, body: { response: regResponse("cred-add") } });
    expect(v.status).toBe(200);
    expect(v.session).toBeUndefined();
    expect((await db().query("SELECT 1 FROM passkeys WHERE account_id = $1", [owner])).rows).toHaveLength(1);
    expect(await count("accounts")).toBe(1);
    // A second add excludes the existing credential.
    const o2 = await pk("POST", "/api/passkeys/add/options", { session, body: {} });
    expect(o2.body.options.excludeCredentials.map((c: { id: string }) => c.id)).toEqual(["cred-add"]);
  });

  it("requires a session and recent proof to add", async () => {
    expect((await pk("POST", "/api/passkeys/add/options", { body: {} })).status).toBe(401);
    const owner = await seedAccount(db());
    const session = await sessionFor(db(), owner);
    await ageSession(session);
    const o = await pk("POST", "/api/passkeys/add/options", { session, body: {} });
    expect(o.status).toBe(403);
    expect(o.body.error).toBe("reauth");
  });

  it("refuses to finish an add in a different session", async () => {
    const owner = await seedAccount(db());
    const a = await sessionFor(db(), owner);
    const b = await sessionFor(db(), owner);
    const o = await pk("POST", "/api/passkeys/add/options", { session: a, body: {} });
    registers("cred-sw");
    const v = await pk("POST", "/api/passkeys/add/verify", { session: b, binding: o.binding, body: { response: regResponse("cred-sw") } });
    expect(v.status).toBe(403);
    expect(v.body.error).toBe("switched");
    expect(await count("passkeys")).toBe(0);
  });

  it("never removes the last sign-in method, removes by opaque handle, and needs recent proof", async () => {
    const { session, credId } = await createAccount();
    const me = await call("GET", "/api/me", { session });
    const handle = me.body.passkeys[0].id;
    const last = await pk("DELETE", `/api/passkeys/${handle}`, { session });
    expect(last.status).toBe(409);
    expect(last.body.error).toBe("last_method");

    const o = await pk("POST", "/api/passkeys/add/options", { session, body: {} });
    registers("cred-second");
    expect((await pk("POST", "/api/passkeys/add/verify", { session, binding: o.binding, body: { response: regResponse("cred-second") } })).status).toBe(200);
    expect((await pk("DELETE", `/api/passkeys/${credId}`, { session })).status).toBe(404);

    await ageSession(session);
    expect((await pk("DELETE", `/api/passkeys/${handle}`, { session })).body.error).toBe("reauth");
    await db().query("UPDATE sessions SET created_at = now()");
    expect((await pk("DELETE", `/api/passkeys/${handle}`, { session })).status).toBe(200);
    expect((await db().query<{ credential_id: string }>("SELECT credential_id FROM passkeys")).rows.map((r) => r.credential_id)).toEqual(["cred-second"]);
  });

  it("lets only one of two concurrent removals of the last two passkeys win", async () => {
    const { session } = await createAccount();
    const o = await pk("POST", "/api/passkeys/add/options", { session, body: {} });
    registers("cred-two");
    await pk("POST", "/api/passkeys/add/verify", { session, binding: o.binding, body: { response: regResponse("cred-two") } });
    const handles: string[] = (await call("GET", "/api/me", { session })).body.passkeys.map((p: { id: string }) => p.id);
    const results = await Promise.all(handles.map((h) => pk("DELETE", `/api/passkeys/${h}`, { session })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await count("passkeys")).toBe(1);
  });

  it("deleting the account removes its passkeys and challenges", async () => {
    const { session, accountId } = await createAccount();
    await pk("POST", "/api/passkeys/add/options", { session, body: {} });
    expect((await call("DELETE", "/api/account", { session })).status).toBe(200);
    expect((await db().query("SELECT 1 FROM passkeys WHERE account_id = $1", [accountId])).rows).toHaveLength(0);
    expect((await db().query("SELECT 1 FROM passkey_challenges WHERE account_id = $1", [accountId])).rows).toHaveLength(0);
  });
});

describe("client ceremony", () => {
  /** Route the client's same-origin fetches to the server, keeping a cookie jar like a browser. */
  function browser() {
    const jar = new Map<string, string>();
    vi.stubGlobal("window", { PublicKeyCredential: function PublicKeyCredential() {}, location: { assign: vi.fn() } });
    vi.stubGlobal("navigator", { credentials: {} });
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const { dispatch } = await import("@/server/routes");
      const path = String(input);
      const headers = new Headers(init?.headers);
      headers.set("origin", ORIGIN);
      headers.set("cookie", [...jar].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("; "));
      const res = await dispatch(new Request(`${ORIGIN}${path}`, { ...init, headers }), path.replace(/^\/api\//, "").split("?")[0].split("/"));
      for (const c of res.headers.getSetCookie()) {
        const [pair] = c.split(";");
        const i = pair.indexOf("=");
        const v = decodeURIComponent(pair.slice(i + 1));
        if (c.includes("Max-Age=0")) jar.delete(pair.slice(0, i));
        else jar.set(pair.slice(0, i), v);
      }
      return res;
    });
    return jar;
  }

  it("keeps the dialog usable after a cancelled prompt", async () => {
    browser();
    const lib = await import("@simplewebauthn/browser");
    vi.mocked(lib.startRegistration).mockRejectedValueOnce(Object.assign(new Error("The operation either timed out or was not allowed."), { name: "NotAllowedError" }));
    const { runPasskey, PasskeyError } = await import("@/client/passkeys");
    const err = await runPasskey("create").catch((e) => e);
    expect(err).toBeInstanceOf(PasskeyError);
    expect(err.code).toBe("cancelled");
    expect(err.message).toBe("Passkey cancelled. Try again.");
    expect(await count("accounts")).toBe(0);
  });

  it("creates an account through the client and signs it in", async () => {
    const jar = browser();
    const lib = await import("@simplewebauthn/browser");
    vi.mocked(lib.startRegistration).mockResolvedValueOnce(regResponse("cred-client") as unknown as Awaited<ReturnType<typeof lib.startRegistration>>);
    registers("cred-client");
    const { runPasskey } = await import("@/client/passkeys");
    await runPasskey("create");
    expect(vi.mocked(lib.startRegistration).mock.calls[0][0].optionsJSON.rp.name).toBe("SwipeSort");
    expect(jar.get("bs_session")).toBeTruthy();
    expect((await call("GET", "/api/me", { session: jar.get("bs_session") })).status).toBe(200);
  });

  it("reports an unknown passkey without signing up", async () => {
    browser();
    const lib = await import("@simplewebauthn/browser");
    vi.mocked(lib.startAuthentication).mockResolvedValueOnce(authResponse("ghost", handleOf(crypto.randomUUID())) as unknown as Awaited<ReturnType<typeof lib.startAuthentication>>);
    const { runPasskey } = await import("@/client/passkeys");
    const err = await runPasskey("login").catch((e) => e);
    expect(err.code).toBe("unknown");
    expect(await count("accounts")).toBe(0);
  });
});
