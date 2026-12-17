import "server-only";
// Passkeys are independent sign-in methods: `create` makes a new account only after a verified
// registration, `login` signs in with a discoverable credential, `add` attaches one to the signed-in
// account. Challenges are bound to an opaque browser cookie, stored hashed and consumed once.

import { randomUUID } from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { z } from "zod";
import { currentAccount, issueSession, lockMethods, passkeyHandle, requireRecentAuth, type Account } from "./auth";
import { getConfig, rpId } from "./config";
import { randomToken, sha256 } from "./crypto";
import { db } from "./db";
import { assertSameOrigin, clientIp, cookieName, cookies, HttpError, json, notFound, rateLimit, setCookie, unauthorized } from "./http";

export const PURPOSES = ["create", "login", "add"] as const;
export type PasskeyPurpose = (typeof PURPOSES)[number];

const RP_NAME = "SwipeSort";
const CHALLENGE_MINUTES = 5;
const BINDING = "bs_passkey";

/** The browser's credential JSON; the WebAuthn library validates its contents. */
export const PasskeyResponse = z
  .object({
    id: z.string().min(1).max(1024),
    rawId: z.string().min(1).max(1024),
    type: z.literal("public-key"),
    response: z.record(z.string(), z.unknown()),
    clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
    authenticatorAttachment: z.string().max(40).optional(),
  })
  .strict();
export type PasskeyResponse = z.infer<typeof PasskeyResponse>;

const uuidBytes = (id: string) => new Uint8Array(Buffer.from(id.replace(/-/g, ""), "hex"));
const uuidFromBase64url = (s: string): string | null => {
  const hex = Buffer.from(s, "base64url").toString("hex");
  return hex.length === 32 ? `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` : null;
};

/** A readable account label derived from the account id; no email, nothing personal. */
export const labelFor = (accountId: string) => `Reader ${sha256(`label:${accountId}`).replace(/[^A-Za-z0-9]/g, "").slice(0, 6).toUpperCase()}`;

function purposeOf(raw: string): PasskeyPurpose {
  if (!(PURPOSES as readonly string[]).includes(raw)) throw notFound();
  return raw as PasskeyPurpose;
}

const expired = () => new HttpError(400, "passkey_expired", "That passkey request expired. Try again.");
const failed = () => new HttpError(400, "passkey_failed", "That passkey couldn't be verified. Try again.");

async function signedIn(req: Request): Promise<Account> {
  const account = await currentAccount(req);
  if (!account) throw unauthorized();
  return account;
}

/** POST /api/passkeys/:purpose/options */
export async function passkeyOptions(req: Request, rawPurpose: string): Promise<Response> {
  const purpose = purposeOf(rawPurpose);
  assertSameOrigin(req);
  const cfg = getConfig();
  const rpID = rpId(cfg);
  let account: Account | null = null;
  if (purpose === "add") {
    account = await signedIn(req);
    await rateLimit("login", `passkey:${account.id}`);
    requireRecentAuth(account);
  } else {
    await rateLimit("login", clientIp(req));
  }

  let options: Awaited<ReturnType<typeof generateRegistrationOptions>> | Awaited<ReturnType<typeof generateAuthenticationOptions>>;
  let userHandle: string | null = null;
  if (purpose === "login") {
    options = await generateAuthenticationOptions({ rpID, userVerification: "required", allowCredentials: [], timeout: 120_000 });
  } else {
    let label: string;
    let exclude: { id: string; transports?: string[] }[] = [];
    if (account) {
      userHandle = account.id;
      label = account.username;
      const { rows } = await db().query<{ credential_id: string; transports: string[] }>("SELECT credential_id, transports FROM passkeys WHERE account_id = $1", [account.id]);
      exclude = rows.map((r) => ({ id: r.credential_id, transports: r.transports }));
    } else {
      // The future account id doubles as the opaque WebAuthn user handle; its label is unique.
      userHandle = randomUUID();
      for (let i = 0; i < 5; i++) {
        const { rows } = await db().query("SELECT 1 FROM accounts WHERE username = $1", [labelFor(userHandle)]);
        if (!rows.length) break;
        userHandle = randomUUID();
      }
      label = labelFor(userHandle);
    }
    options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID,
      userName: label,
      userDisplayName: label,
      userID: uuidBytes(userHandle),
      attestationType: "none",
      excludeCredentials: exclude,
      authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
      timeout: 120_000,
    });
  }

  const binding = randomToken();
  await db().query("DELETE FROM passkey_challenges WHERE expires_at < now()");
  await db().query(
    `INSERT INTO passkey_challenges(binding_hash, challenge, purpose, account_id, session_hash, user_handle, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + ($7 || ' minutes')::interval)`,
    [sha256(binding), options.challenge, purpose, account?.id ?? null, account?.session_hash ?? null, userHandle, String(CHALLENGE_MINUTES)],
  );
  return json({ options }, 200, { "Set-Cookie": setCookie(cookieName(BINDING), binding, CHALLENGE_MINUTES * 60) });
}

type Challenge = { challenge: string; purpose: string; account_id: string | null; session_hash: string | null; user_handle: string | null; expired: boolean };

/** POST /api/passkeys/:purpose/verify (the body is already validated by the route). */
export async function finishPasskey(req: Request, rawPurpose: string, response: PasskeyResponse): Promise<Response> {
  const purpose = purposeOf(rawPurpose);
  assertSameOrigin(req);
  const cfg = getConfig();
  const rpID = rpId(cfg);
  await rateLimit("login", clientIp(req));
  const clear = setCookie(cookieName(BINDING), "", 0);

  // Consume the challenge first: one verification per challenge, success or not.
  const binding = cookies(req).get(cookieName(BINDING));
  if (!binding) throw expired();
  const { rows } = await db().query<Challenge>(
    "DELETE FROM passkey_challenges WHERE binding_hash = $1 RETURNING challenge, purpose, account_id, session_hash, user_handle, expires_at < now() AS expired",
    [sha256(binding)],
  );
  const ch = rows[0];
  if (!ch || ch.expired || ch.purpose !== purpose) throw expired();

  if (purpose === "login") {
    const { rows: found } = await db().query<{ credential_id: string; account_id: string; public_key: Uint8Array; counter: string | number; transports: string[] }>(
      "SELECT credential_id, account_id, public_key, counter, transports FROM passkeys WHERE credential_id = $1",
      [response.id],
    );
    const key = found[0];
    if (!key) throw new HttpError(400, "passkey_unknown", "This passkey isn't registered with SwipeSort. Create a new one or sign in another way.");
    // A discoverable credential names its user; it must be the account that owns the key.
    const handle = response.response.userHandle;
    if (typeof handle !== "string" || uuidFromBase64url(handle) !== key.account_id) throw failed();
    let verified;
    try {
      verified = await verifyAuthenticationResponse({
        response: response as unknown as AuthenticationResponseJSON,
        expectedChallenge: ch.challenge,
        expectedOrigin: cfg.origin,
        expectedRPID: rpID,
        requireUserVerification: true,
        credential: { id: key.credential_id, publicKey: new Uint8Array(key.public_key), counter: Number(key.counter), transports: key.transports },
      });
    } catch {
      throw failed();
    }
    if (!verified.verified || verified.authenticationInfo.credentialID !== key.credential_id) throw failed();
    const next = verified.authenticationInfo.newCounter;
    // Counters only move forward; a stale or concurrent use loses (authenticators that report 0 stay at 0).
    const session = await db().transaction(async (tx) => {
      const { rows: updated } = await tx.query(
        `UPDATE passkeys SET counter = $2, last_used_at = now()
          WHERE credential_id = $1 AND account_id = $3 AND (counter < $2 OR (counter = 0 AND $2 = 0)) RETURNING credential_id`,
        [key.credential_id, next, key.account_id],
      );
      if (!updated.length) throw failed();
      return issueSession(key.account_id, tx);
    });
    return json({ ok: true }, 200, { "Set-Cookie": session });
  }

  // create | add: a verified registration.
  let account: Account | null = null;
  if (purpose === "add") {
    account = await signedIn(req);
    if (ch.account_id !== account.id || ch.session_hash !== account.session_hash) throw new HttpError(403, "switched", "You signed in as someone else meanwhile. Try again.");
    requireRecentAuth(account);
  }
  const owner = purpose === "add" ? account!.id : ch.user_handle;
  if (!owner) throw expired();
  let reg;
  try {
    reg = await verifyRegistrationResponse({
      response: response as unknown as RegistrationResponseJSON,
      expectedChallenge: ch.challenge,
      expectedOrigin: cfg.origin,
      expectedRPID: rpID,
      requireUserVerification: true,
    });
  } catch {
    throw failed();
  }
  if (!reg.verified || !reg.registrationInfo) throw failed();
  const cred = reg.registrationInfo.credential;
  const transports = (cred.transports ?? []).filter((t): t is string => typeof t === "string").slice(0, 10);

  try {
    const session = await db().transaction(async (tx) => {
      if (purpose === "create") await tx.query("INSERT INTO accounts(id, username) VALUES ($1, $2)", [owner, labelFor(owner)]);
      else await lockMethods(tx, owner);
      await tx.query("INSERT INTO passkeys(credential_id, account_id, public_key, counter, transports, last_used_at) VALUES ($1, $2, $3, $4, $5, now())", [
        cred.id,
        owner,
        Buffer.from(cred.publicKey),
        cred.counter,
        JSON.stringify(transports),
      ]);
      return purpose === "create" ? issueSession(owner, tx) : null;
    });
    return json({ ok: true }, purpose === "create" ? 201 : 200, session ? { "Set-Cookie": session } : { "Set-Cookie": clear });
  } catch (e) {
    if ((e as { code?: string })?.code === "23505") throw new HttpError(409, "passkey_exists", "This passkey is already registered with SwipeSort. Sign in with it instead.");
    throw e;
  }
}

/** DELETE /api/passkeys/:id (an opaque handle, never the credential id). */
export async function removePasskey(req: Request, account: Account, handle: string): Promise<Response> {
  assertSameOrigin(req);
  await rateLimit("login", `passkey:${account.id}`);
  requireRecentAuth(account);
  await db().transaction(async (tx) => {
    const methods = await lockMethods(tx, account.id);
    const { rows } = await tx.query<{ credential_id: string }>("SELECT credential_id FROM passkeys WHERE account_id = $1", [account.id]);
    const target = rows.find((r) => passkeyHandle(r.credential_id) === handle);
    if (!target) throw notFound();
    if (methods.total <= 1) throw new HttpError(409, "last_method", "This is your only way to sign in. Add another passkey or connect a service first.");
    await tx.query("DELETE FROM passkeys WHERE credential_id = $1 AND account_id = $2", [target.credential_id, account.id]);
  });
  return json({ ok: true });
}
