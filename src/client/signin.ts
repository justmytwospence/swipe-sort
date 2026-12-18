"use client";
// Sign-in and linking with Hardcover or Trakt, from any page. On the web both are redirects through
// the provider, as they always were. In a native shell the provider runs in the system browser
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

async function finish(outcome: AuthSessionOutcome, failed: (reason: string) => string): Promise<AuthResult> {
  if (outcome.kind !== "callback") return "cancelled";
  let params: URLSearchParams;
  try {
    params = new URL(outcome.url).searchParams;
  } catch {
    window.location.assign(failed("failed"));
    return "navigating";
  }
  const code = params.get("code");
  if (!code) {
    window.location.assign(failed(params.get("error") ?? "failed"));
    return "navigating";
  }
  try {
    const { returnTo } = await post<{ returnTo?: string }>("/api/auth/handoff", { code });
    window.location.assign(local(returnTo) ? returnTo : "/");
  } catch (e) {
    // 403 switched: a link finished in another session. Anything else (expired, replayed, offline) is a plain failure.
    window.location.assign(failed(e instanceof ApiError && e.code === "switched" ? "switched" : "failed"));
  }
  return "navigating";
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
