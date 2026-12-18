// @vitest-environment jsdom
// Provider sign-in and linking from the pages. On the web they stay plain redirects; in a native shell
// (a mocked `window.webkit.messageHandlers.swipesort` handler) the provider runs in the system browser
// session, and the page redeems the returned code at POST /api/auth/handoff and goes where the server
// says, or, for the native bridge, reports how it ended without moving.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/client/api";
import { linkOutcome, linkProvider, onSignInClick, signIn, signInOutcome, signInPath } from "@/client/signin";

const root = document.documentElement;
const ORIGIN = window.location.origin;
const assign = vi.fn();
let open: ReturnType<typeof vi.fn<(a: { url: string }) => Promise<unknown>>>;
let sent: { url: string; method: string; body: unknown }[];
let answer: (url: string) => Response;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function shell(callback: (url: string) => unknown) {
  root.dataset.platform = "ios";
  open = vi.fn(async ({ url }: { url: string }) => callback(url));
  const postMessage = vi.fn(async (m: { type: string; url: string }) => (m.type === "authSession" ? open({ url: m.url }) : null));
  Object.assign(window, { webkit: { messageHandlers: { swipesort: { postMessage } } } });
}

beforeEach(() => {
  delete root.dataset.platform;
  assign.mockReset();
  sent = [];
  answer = () => json(500, {});
  vi.stubGlobal("location", { origin: ORIGIN, hostname: new URL(ORIGIN).hostname, assign });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      sent.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return answer(url);
    }),
  );
});
afterEach(() => {
  Reflect.deleteProperty(window, "webkit");
  delete root.dataset.platform;
  vi.unstubAllGlobals();
});

describe("signInPath", () => {
  it("is the provider's start route, with the return page when there is one", () => {
    expect(signInPath("hardcover")).toBe("/api/auth/start");
    expect(signInPath("trakt")).toBe("/api/auth/trakt/start");
    expect(signInPath("hardcover", "/account")).toBe("/api/auth/start?return=/account");
  });
});

describe("signIn on the web", () => {
  it("is the same-window redirect it always was", async () => {
    expect(await signIn("trakt", "/account")).toBe("navigating");
    expect(assign).toHaveBeenCalledExactlyOnceWith("/api/auth/trakt/start?return=/account");
    expect(sent).toEqual([]);
  });

  it("stays a redirect in an app without the message handler", async () => {
    root.dataset.platform = "ios";
    Object.assign(window, { webkit: { messageHandlers: {} } });
    await signIn("hardcover");
    expect(assign).toHaveBeenCalledExactlyOnceWith("/api/auth/start");
  });
});

describe("signIn in the native shell", () => {
  it("opens the start route with ?native=ios, redeems the code and goes where the server says", async () => {
    shell(() => ({ url: "swipesort-staging://auth?code=the-code" }));
    answer = (url) => (url === "/api/auth/handoff" ? json(200, { returnTo: "/account" }) : json(404, {}));
    expect(await signIn("trakt", "/account")).toBe("navigating");
    expect(open).toHaveBeenCalledExactlyOnceWith({ url: `${ORIGIN}/api/auth/trakt/start?return=%2Faccount&native=ios` });
    expect(sent).toEqual([{ url: "/api/auth/handoff", method: "POST", body: { code: "the-code" } }]);
    expect(assign).toHaveBeenCalledExactlyOnceWith("/account");
  });

  it("stays on the page when the user backs out of the sheet", async () => {
    shell(() => Promise.reject(new Error("cancelled")));
    expect(await signIn("hardcover")).toBe("cancelled");
    expect(sent).toEqual([]);
    expect(assign).not.toHaveBeenCalled();
  });

  it("shows the provider's error where the web flow would", async () => {
    shell(() => ({ url: "swipesort://auth?error=denied" }));
    await signIn("trakt");
    expect(assign).toHaveBeenCalledExactlyOnceWith("/?signin=denied&provider=trakt");
    shell(() => ({ url: "swipesort://auth?error=unavailable" }));
    await signIn("hardcover");
    expect(assign).toHaveBeenLastCalledWith("/?signin=unavailable");
    expect(sent).toEqual([]);
  });

  it("reports a refused code as a failed sign-in", async () => {
    shell(() => ({ url: "swipesort://auth?code=stale" }));
    answer = () => json(400, { error: "invalid_code", message: "That sign-in expired." });
    await signIn("hardcover");
    expect(assign).toHaveBeenCalledExactlyOnceWith("/?signin=failed");
  });

  it("never follows a return address off this site", async () => {
    shell(() => ({ url: "swipesort://auth?code=c" }));
    answer = () => json(200, { returnTo: "//evil.example/" });
    await signIn("hardcover");
    expect(assign).toHaveBeenCalledExactlyOnceWith("/");
  });
});

describe("linkProvider", () => {
  it("on the web posts no platform and follows the provider URL", async () => {
    answer = () => json(200, { url: "https://trakt.example/oauth/authorize?state=s" });
    expect(await linkProvider("trakt")).toBe("navigating");
    expect(sent).toEqual([{ url: "/api/account/link/trakt", method: "POST", body: {} }]);
    expect(assign).toHaveBeenCalledExactlyOnceWith("https://trakt.example/oauth/authorize?state=s");
  });

  it("natively opens the one-time ticket in the system browser and finishes the link here", async () => {
    const ticket = `${ORIGIN}/api/auth/native/link?ticket=t`;
    shell(() => ({ url: "swipesort://auth?code=linked" }));
    answer = (url) => (url === "/api/account/link/trakt" ? json(200, { url: ticket }) : json(200, { returnTo: "/account?linked=trakt" }));
    expect(await linkProvider("trakt")).toBe("navigating");
    expect(sent.map((s) => [s.url, s.body])).toEqual([
      ["/api/account/link/trakt", { native: "ios" }],
      ["/api/auth/handoff", { code: "linked" }],
    ]);
    expect(open).toHaveBeenCalledExactlyOnceWith({ url: ticket });
    expect(assign).toHaveBeenCalledExactlyOnceWith("/account?linked=trakt");
  });

  it("natively reports a link finished in another session, and the ticket's errors, on Account", async () => {
    shell(() => ({ url: "swipesort://auth?code=c" }));
    answer = (url) => (url === "/api/account/link/hardcover" ? json(200, { url: `${ORIGIN}/t` }) : json(403, { error: "switched", message: "x" }));
    await linkProvider("hardcover");
    expect(assign).toHaveBeenCalledExactlyOnceWith("/account?link=switched&provider=hardcover");
    shell(() => ({ url: "swipesort://auth?error=expired" }));
    await linkProvider("hardcover");
    expect(assign).toHaveBeenLastCalledWith("/account?link=expired&provider=hardcover");
  });

  it("natively stays on the page when the user backs out", async () => {
    shell(() => Promise.reject(new Error("cancelled")));
    answer = () => json(200, { url: `${ORIGIN}/t` });
    expect(await linkProvider("trakt")).toBe("cancelled");
    expect(assign).not.toHaveBeenCalled();
  });

  it("throws the server's refusal (a fresh sign-in needed) either way", async () => {
    answer = () => json(403, { error: "reauth", message: "Sign in again first." });
    await expect(linkProvider("trakt")).rejects.toMatchObject({ code: "reauth" });
    shell(() => ({}));
    await expect(linkProvider("trakt")).rejects.toBeInstanceOf(ApiError);
    expect(open).not.toHaveBeenCalled();
  });
});

describe("onSignInClick", () => {
  it("lets the link navigate on the web", () => {
    const preventDefault = vi.fn();
    const before = vi.fn();
    onSignInClick("hardcover", undefined, before)({ preventDefault });
    expect(before).toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it("opens the system browser instead in a native shell", async () => {
    shell(() => Promise.reject(new Error("cancelled")));
    const preventDefault = vi.fn();
    onSignInClick("trakt", "/account")({ preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith({ url: `${ORIGIN}/api/auth/trakt/start?return=%2Faccount&native=ios` }));
  });
});

describe("for the native bridge", () => {
  it("signs in without moving the page", async () => {
    shell(() => ({ url: "swipesort://auth?code=c" }));
    answer = () => json(200, { returnTo: "/" });
    expect(await signInOutcome("trakt")).toBe("ok");
    expect(open).toHaveBeenCalledExactlyOnceWith({ url: `${ORIGIN}/api/auth/trakt/start?native=ios` });
    expect(sent).toEqual([{ url: "/api/auth/handoff", method: "POST", body: { code: "c" } }]);
    expect(assign).not.toHaveBeenCalled();
  });

  it("reports backing out, provider errors, refused codes and refused identities", async () => {
    shell(() => Promise.reject(new Error("cancelled")));
    expect(await signInOutcome("hardcover")).toBe("cancelled");
    shell(() => ({ url: "swipesort://auth?error=denied" }));
    expect(await signInOutcome("hardcover")).toBe("failed");
    shell(() => ({ url: "swipesort://auth?code=stale" }));
    answer = () => json(400, { error: "invalid_code", message: "That sign-in expired." });
    expect(await signInOutcome("hardcover")).toBe("failed");
    answer = () => json(200, { returnTo: "/?signin=disconnected&provider=trakt" });
    expect(await signInOutcome("trakt")).toBe("failed");
    expect(assign).not.toHaveBeenCalled();
  });

  it("fails rather than redirecting where there is no app session", async () => {
    expect(await signInOutcome("hardcover")).toBe("failed");
    expect(await linkOutcome("hardcover")).toBe("failed");
    expect(assign).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it("links without moving the page", async () => {
    shell(() => ({ url: "swipesort://auth?code=l" }));
    answer = (url) => (url === "/api/account/link/trakt" ? json(200, { url: `${ORIGIN}/t` }) : json(200, { returnTo: "/account?linked=trakt" }));
    expect(await linkOutcome("trakt")).toBe("ok");
    answer = (url) => (url === "/api/account/link/trakt" ? json(200, { url: `${ORIGIN}/t` }) : json(200, { returnTo: "/account?link=taken&provider=trakt" }));
    expect(await linkOutcome("trakt")).toBe("failed");
    shell(() => ({ cancelled: true }));
    expect(await linkOutcome("trakt")).toBe("cancelled");
    expect(assign).not.toHaveBeenCalled();
  });
});
