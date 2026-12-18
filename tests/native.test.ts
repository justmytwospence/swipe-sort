// @vitest-environment jsdom
// The native services and the platform attributes. On the web every call falls back; in the app the
// same calls become messages to its `window.webkit.messageHandlers.swipesort` handler, defensively.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { haptic, NATIVE_UA, nativeAuthPlatform, nativeScheme, openAuthSession, platform, platformFromUserAgent, postNative, share, shellFor, statusBar } from "@/client/native";
import { themeBootstrap } from "@/ui/appearance";

type Message = { type: string } & Record<string, unknown>;
const root = document.documentElement;
const setPlatform = (p?: string) => (p ? (root.dataset.platform = p) : delete root.dataset.platform);
/** The app's reply-capable message handler, answering each message with `reply`. */
const app = (reply: (m: Message) => unknown = () => null) => {
  const postMessage = vi.fn(async (m: Message) => reply(m));
  Object.assign(window, { webkit: { messageHandlers: { swipesort: { postMessage } } } });
  return postMessage;
};

beforeEach(() => setPlatform());
afterEach(() => {
  Reflect.deleteProperty(window, "webkit");
  Reflect.deleteProperty(navigator, "share");
  Reflect.deleteProperty(navigator, "clipboard");
  setPlatform();
  delete root.dataset.shell;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("platform", () => {
  it("reads the native token from the user agent", () => {
    expect(platformFromUserAgent("Mozilla/5.0 (iPhone) AppleWebKit SwipeSortApp/1.4 (ios)")).toBe("ios");
    expect(platformFromUserAgent("Mozilla/5.0 (Linux; Android 15) SwipeSortApp/2.0.1 (android)")).toBe("android");
    expect(platformFromUserAgent("Mozilla/5.0 (iPhone) Safari/604.1")).toBe("web");
    expect(NATIVE_UA.test("SwipeSortApp (ios)")).toBe(false);
  });

  it("is the attribute the bootstrap set, else the user agent, else web", () => {
    expect(platform()).toBe("web");
    setPlatform("ios");
    expect(platform()).toBe("ios");
    setPlatform("android");
    expect(platform()).toBe("android");
  });

  it("shells: native wins, then pwa, then browser", () => {
    expect(shellFor("ios", false)).toBe("native");
    expect(shellFor("android", true)).toBe("native");
    expect(shellFor("web", true)).toBe("pwa");
    expect(shellFor("web", false)).toBe("browser");
  });
});

describe("the head bootstrap sets data-platform and data-shell before paint", () => {
  const boot = (ua: string, standalone = false) => {
    vi.stubGlobal("navigator", { userAgent: ua, standalone: undefined });
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q === "(display-mode: standalone)" && standalone, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    try {
      new Function(themeBootstrap)();
    } finally {
      window.matchMedia = real;
    }
    return [root.dataset.platform, root.dataset.shell];
  };

  it("a plain browser", () => expect(boot("Mozilla/5.0 Safari/604.1")).toEqual(["web", "browser"]));
  it("an installed PWA", () => expect(boot("Mozilla/5.0 Safari/604.1", true)).toEqual(["web", "pwa"]));
  it("the iOS shell", () => expect(boot("Mozilla/5.0 SwipeSortApp/1.0 (ios)")).toEqual(["ios", "native"]));
  it("the Android shell, even when it also reports standalone", () => expect(boot("Mozilla/5.0 SwipeSortApp/1.0 (android)", true)).toEqual(["android", "native"]));
  it("still sets the theme", () => {
    boot("Mozilla/5.0");
    expect(root.dataset.theme).toMatch(/^(light|dark)$/);
  });
});

describe("haptic", () => {
  it("does nothing on the web, even when a handler happens to exist", () => {
    const post = app();
    haptic("impact");
    expect(post).not.toHaveBeenCalled();
  });

  it("sends each kind to the app", async () => {
    setPlatform("ios");
    const post = app();
    haptic("impact");
    haptic("success");
    haptic("warning");
    haptic("select");
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(4));
    expect(post.mock.calls.map(([m]) => m)).toEqual([
      { type: "haptic", kind: "impact" },
      { type: "haptic", kind: "success" },
      { type: "haptic", kind: "warning" },
      { type: "haptic", kind: "select" },
    ]);
  });

  it("never throws when the handler is missing or fails", async () => {
    setPlatform("android");
    expect(() => haptic("impact")).not.toThrow();
    Object.assign(window, { webkit: { messageHandlers: {} } });
    expect(() => haptic("success")).not.toThrow();
    app(() => Promise.reject(new Error("no haptics engine")));
    expect(() => haptic("impact")).not.toThrow();
    Object.assign(window, { webkit: { messageHandlers: { swipesort: { postMessage: () => { throw new Error("sync throw"); } } } } });
    expect(() => haptic("impact")).not.toThrow();
    await Promise.resolve();
  });
});

describe("postNative", () => {
  it("reports a missing handler, the reply, or a rejection", async () => {
    expect(await postNative({ type: "haptic", kind: "select" })).toEqual({ kind: "missing" });
    app(() => "shared");
    expect(await postNative({ type: "share", url: "https://x" })).toEqual({ kind: "ok", reply: "shared" });
    app(() => undefined);
    expect(await postNative({ type: "theme", theme: "dark" })).toEqual({ kind: "ok", reply: null });
    app(() => Promise.reject(new Error("nope")));
    expect(await postNative({ type: "theme", theme: "dark" })).toEqual({ kind: "error" });
  });
});

describe("share", () => {
  const data = { title: "Best of 2025", text: "Ranked two at a time", url: "https://swipesort.net/p/abc" };

  it("uses navigator.share where there is one", async () => {
    const nav = vi.fn(async () => undefined);
    Object.assign(navigator, { share: nav });
    expect(await share(data)).toBe("shared");
    expect(nav).toHaveBeenCalledWith(data);
  });

  it("reports a dismissed share sheet as cancelled, without copying", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { share: vi.fn(async () => Promise.reject(new DOMException("closed", "AbortError"))), clipboard: { writeText } });
    expect(await share(data)).toBe("cancelled");
    expect(writeText).not.toHaveBeenCalled();
  });

  it("copies the link when there is no share sheet, or when it fails", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    expect(await share(data)).toBe("copied");
    expect(writeText).toHaveBeenCalledWith(data.url);
    Object.assign(navigator, { share: vi.fn(async () => Promise.reject(new DOMException("no", "NotAllowedError"))) });
    expect(await share(data)).toBe("copied");
  });

  it("says so when nothing worked", async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => Promise.reject(new Error("denied"))) } });
    expect(await share(data)).toBe("failed");
  });

  it("hands the link to the system share sheet in the app", async () => {
    setPlatform("ios");
    const post = app(() => "shared");
    const nav = vi.fn();
    Object.assign(navigator, { share: nav });
    expect(await share(data)).toBe("shared");
    expect(post).toHaveBeenCalledWith({ type: "share", ...data });
    expect(nav).not.toHaveBeenCalled();
  });

  it("treats a dismissed or rejected native share as cancelled: no second share, no copy", async () => {
    setPlatform("android");
    const writeText = vi.fn(async () => undefined);
    const nav = vi.fn(async () => undefined);
    Object.assign(navigator, { share: nav, clipboard: { writeText } });
    app(() => "cancelled");
    expect(await share(data)).toBe("cancelled");
    app(() => Promise.reject(new Error("Share canceled")));
    expect(await share(data)).toBe("cancelled");
    expect(nav).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
  });

  it("falls back to navigator.share, then the clipboard, only when the app's handler is missing", async () => {
    setPlatform("ios");
    const nav = vi.fn(async () => undefined);
    Object.assign(navigator, { share: nav });
    Object.assign(window, { webkit: { messageHandlers: {} } });
    expect(await share(data)).toBe("shared");
    expect(nav).toHaveBeenCalledWith(data);
    Reflect.deleteProperty(navigator, "share");
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    Reflect.deleteProperty(window, "webkit");
    expect(await share(data)).toBe("copied");
    expect(writeText).toHaveBeenCalledWith(data.url);
  });
});

describe("openAuthSession", () => {
  it("is unavailable on the web, even when a handler happens to exist", async () => {
    const post = app();
    expect(nativeAuthPlatform()).toBeNull();
    expect(await openAuthSession("https://swipesort.net/api/auth/start")).toEqual({ kind: "unavailable" });
    expect(post).not.toHaveBeenCalled();
  });

  it("is unavailable in an app without the handler", async () => {
    setPlatform("ios");
    expect(nativeAuthPlatform()).toBeNull();
    expect(await openAuthSession("https://swipesort.net/api/auth/start?native=ios")).toEqual({ kind: "unavailable" });
  });

  it("opens the system browser session with the callback scheme and resolves the callback URL", async () => {
    setPlatform("ios");
    const post = app(() => ({ url: "swipesort://auth?code=abc" }));
    expect(nativeAuthPlatform()).toBe("ios");
    expect(await openAuthSession("https://swipesort.net/api/auth/start?native=ios")).toEqual({ kind: "callback", url: "swipesort://auth?code=abc" });
    expect(post).toHaveBeenCalledWith({ type: "authSession", url: "https://swipesort.net/api/auth/start?native=ios", scheme: "swipesort" });
  });

  it("is cancelled when the app says so, rejects, or returns nothing", async () => {
    setPlatform("android");
    app(() => ({ cancelled: true }));
    expect(await openAuthSession("https://swipesort.net/api/auth/start?native=android")).toEqual({ kind: "cancelled" });
    app(() => Promise.reject(new Error("User cancelled")));
    expect(await openAuthSession("https://swipesort.net/api/auth/start?native=android")).toEqual({ kind: "cancelled" });
    app(() => undefined);
    expect(await openAuthSession("https://swipesort.net/api/auth/start?native=android")).toEqual({ kind: "cancelled" });
  });

  it("uses the staging scheme on a staging host, as the server does", () => {
    vi.stubGlobal("location", { hostname: "staging.swipesort.net" });
    expect(nativeScheme()).toBe("swipesort-staging");
    vi.stubGlobal("location", { hostname: "swipesort.net" });
    expect(nativeScheme()).toBe("swipesort");
  });
});

describe("statusBar", () => {
  it("does nothing on the web", () => {
    const post = app();
    statusBar("dark");
    expect(post).not.toHaveBeenCalled();
  });

  it("tells the app the page's theme", () => {
    setPlatform("ios");
    const post = app();
    statusBar("dark");
    statusBar("light");
    expect(post.mock.calls).toEqual([[{ type: "theme", theme: "dark" }], [{ type: "theme", theme: "light" }]]);
  });
});
