"use client";
// Sign-in and linking with Hardcover or Trakt, from any page. On the web both are redirects through
// the provider, as they always were. In the native app the provider runs in the system browser
// (docs/platforms.md, "Native layer"): the start URL gets `?native=<platform>`, the session ends on
// `<scheme>://auth?code=…`, and this page redeems the code at POST /api/auth/handoff, which signs in
// or links from the web view's own session.
import { ApiError, post } from "./api";
import type { ProviderId } from "./library";
import { nativeAuthPlatform, openAuthSession, type AuthSessionOutcome } from "./native";

const START: Record<ProviderId, string> = { hardcover: "/api/auth/start", trakt: "/api/auth/trakt/start" };

/** The provider's sign-in route, coming back to `returnTo` (the server accepts a few known pages). */
export function signInPath(provider: ProviderId, returnTo?: string): string {
  return returnTo ? `${START[provider]}?return=${encodeURI(returnTo)}` : START[provider];
}

/** How a sign-in or link started here ended: the page is moving on, or the user backed out and it stays. */
export type AuthResult = "navigating" | "cancelled";

/** Where the web flow would have landed after a failed sign-in (the server's `signinPath`). */
const loginFailed = (provider: ProviderId) => (reason: string) => `/?signin=${encodeURIComponent(reason)}${provider === "hardcover" ? "" : `&provider=${provider}`}`;
/** Where the web flow would have landed after a failed link. */
const linkFailed = (provider: ProviderId) => (reason: string) => `/account?link=${encodeURIComponent(reason)}&provider=${provider}`;

/** Only paths on this site, never another origin. */
const local = (path: unknown): path is string => typeof path === "string" && path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/\\");

/** Where a redeemed session leads, and whether it signed in or linked (false: the page reports why). */
type Redeemed = { kind: "cancelled" } | { kind: "done"; to: string; ok: boolean };

/** A failure page carries its reason as `?signin=` or `?link=`; anything else is a success. */
const succeeded = (to: string) => {
  const q = new URL(to, "http://local").searchParams;
  return !q.has("signin") && !q.has("link");
};

async function redeem(outcome: AuthSessionOutcome, failed: (reason: string) => string): Promise<Redeemed> {
  if (outcome.kind !== "callback") return { kind: "cancelled" };
  let params: URLSearchParams;
  try {
    params = new URL(outcome.url).searchParams;
  } catch {
    return { kind: "done", to: failed("failed"), ok: false };
  }
  const code = params.get("code");
  if (!code) return { kind: "done", to: failed(params.get("error") ?? "failed"), ok: false };
  try {
    const { returnTo } = await post<{ returnTo?: string }>("/api/auth/handoff", { code });
    const to = local(returnTo) ? returnTo : "/";
    return { kind: "done", to, ok: succeeded(to) };
  } catch (e) {
    // 403 switched: a link finished in another session. Anything else (expired, replayed, offline) is a plain failure.
    return { kind: "done", to: failed(e instanceof ApiError && e.code === "switched" ? "switched" : "failed"), ok: false };
  }
}

async function finish(outcome: AuthSessionOutcome, failed: (reason: string) => string): Promise<AuthResult> {
  const r = await redeem(outcome, failed);
  if (r.kind === "cancelled") return "cancelled";
  window.location.assign(r.to);
  return "navigating";
}

/** How a sign-in or link run for the native bridge ended; the page stays where it is either way. */
export type AuthOutcome = "ok" | "cancelled" | "failed";

const outcome = (r: Redeemed): AuthOutcome => (r.kind === "cancelled" ? "cancelled" : r.ok ? "ok" : "failed");

function nativeStart(provider: ProviderId, native: string): string {
  const url = new URL(signInPath(provider), window.location.origin);
  url.searchParams.set("native", native);
  return url.href;
}

/** Signs in (or up) with a provider. */
export async function signIn(provider: ProviderId, returnTo?: string): Promise<AuthResult> {
  const path = signInPath(provider, returnTo);
  const native = nativeAuthPlatform();
  if (!native) {
    window.location.assign(path);
    return "navigating";
  }
  const url = new URL(path, window.location.origin);
  url.searchParams.set("native", native);
  return finish(await openAuthSession(url.href), loginFailed(provider));
}

/**
 * For the native bridge (`/native/bridge`): the native sign-in, reporting how it ended instead of
 * moving the page. Without the app's auth session there is no way to sign in from here: "failed".
 */
export async function signInOutcome(provider: ProviderId): Promise<AuthOutcome> {
  const native = nativeAuthPlatform();
  if (!native) return "failed";
  return outcome(await redeem(await openAuthSession(nativeStart(provider, native)), loginFailed(provider)));
}

/**
 * Click handler for a sign-in link (`<a href={signInPath(…)}>`): on the web the link navigates as it
 * always has; in a native shell it opens the system browser instead.
 */
export function onSignInClick(provider: ProviderId, returnTo?: string, before?: () => void) {
  return (event: { preventDefault(): void }) => {
    before?.();
    if (!nativeAuthPlatform()) return;
    event.preventDefault();
    void signIn(provider, returnTo);
  };
}

/** Links a provider to the signed-in account. Throws the server's ApiError (such as `reauth`) as before. */
export async function linkProvider(provider: ProviderId): Promise<AuthResult> {
  const native = nativeAuthPlatform();
  // Natively the server answers with a one-time ticket URL for the system browser instead of the provider's page.
  const { url } = await post<{ url: string }>(`/api/account/link/${provider}`, native ? { native } : {});
  if (!native) {
    window.location.assign(url);
    return "navigating";
  }
  return finish(await openAuthSession(url), linkFailed(provider));
}

/** For the native bridge: the native link, reporting how it ended instead of moving the page. Throws the server's ApiError as `linkProvider` does. */
export async function linkOutcome(provider: ProviderId): Promise<AuthOutcome> {
  const native = nativeAuthPlatform();
  if (!native) return "failed";
  const { url } = await post<{ url: string }>(`/api/account/link/${provider}`, { native });
  return outcome(await redeem(await openAuthSession(url), linkFailed(provider)));
}
