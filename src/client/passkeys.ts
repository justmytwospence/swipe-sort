"use client";
// Passkey ceremonies. The WebAuthn browser library loads only when a passkey is actually used.

import { ApiError, api, OfflineError, post } from "./api";

export type PasskeyPurpose = "create" | "login" | "add";

export type PasskeyErrorCode = "cancelled" | "unsupported" | "exists" | "unknown" | "expired" | "reauth" | "last_method" | "failed";

export class PasskeyError extends Error {
  constructor(public code: PasskeyErrorCode, message: string) {
    super(message);
  }
}

export const CANCELLED = "Passkey cancelled. Try again.";

const SERVER_CODES: Record<string, PasskeyErrorCode> = {
  passkey_exists: "exists",
  passkey_unknown: "unknown",
  passkey_expired: "expired",
  reauth: "reauth",
  last_method: "last_method",
};

function fromServer(e: unknown): PasskeyError {
  if (e instanceof ApiError) return new PasskeyError(SERVER_CODES[e.code] ?? "failed", e.message);
  if (e instanceof OfflineError) return new PasskeyError("failed", "You appear to be offline.");
  return new PasskeyError("failed", e instanceof Error ? e.message : "The passkey didn't work. Try again.");
}

/** Whether this browser can use passkeys at all (no library load needed). */
export function passkeysSupported(): boolean {
  return typeof window !== "undefined" && typeof window.PublicKeyCredential === "function" && !!navigator.credentials;
}

/**
 * Run a passkey ceremony end to end: options from the server, the browser prompt, server verification.
 * `create` and `login` leave a session cookie behind; `add` attaches the passkey to the signed-in account.
 * Throws PasskeyError with a user-facing message; a dismissed prompt is "Passkey cancelled. Try again."
 */
export async function runPasskey(purpose: PasskeyPurpose): Promise<void> {
  if (!passkeysSupported()) throw new PasskeyError("unsupported", "This browser doesn't support passkeys. Try another browser or sign in with a service.");
  const lib = await import("@simplewebauthn/browser");
  if (!lib.browserSupportsWebAuthn()) throw new PasskeyError("unsupported", "This browser doesn't support passkeys. Try another browser or sign in with a service.");
  let options: unknown;
  try {
    ({ options } = await post<{ options: unknown }>(`/api/passkeys/${purpose}/options`, {}));
  } catch (e) {
    throw fromServer(e);
  }
  let response: unknown;
  try {
    response =
      purpose === "login"
        ? await lib.startAuthentication({ optionsJSON: options as Parameters<typeof lib.startAuthentication>[0]["optionsJSON"] })
        : await lib.startRegistration({ optionsJSON: options as Parameters<typeof lib.startRegistration>[0]["optionsJSON"] });
  } catch (e) {
    const code = (e as { code?: string })?.code;
    const name = (e as { name?: string })?.name;
    if (code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") throw new PasskeyError("exists", "This device already has a SwipeSort passkey for this account.");
    if (code === "ERROR_CEREMONY_ABORTED" || name === "NotAllowedError" || name === "AbortError") throw new PasskeyError("cancelled", CANCELLED);
    if (name === "NotSupportedError" || code === "ERROR_AUTHENTICATOR_MISSING_DISCOVERABLE_CREDENTIAL_SUPPORT" || code === "ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT")
      throw new PasskeyError("unsupported", "This device can't store a passkey that SwipeSort can use.");
    throw new PasskeyError("failed", "The passkey didn't work. Try again.");
  }
  try {
    await post(`/api/passkeys/${purpose}/verify`, { response });
  } catch (e) {
    throw fromServer(e);
  }
}

/** Remove a passkey by its opaque handle. */
export async function removePasskey(id: string): Promise<void> {
  try {
    await api("DELETE", `/api/passkeys/${encodeURIComponent(id)}`);
  } catch (e) {
    throw fromServer(e);
  }
}
