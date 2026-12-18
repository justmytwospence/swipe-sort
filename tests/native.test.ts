// @vitest-environment jsdom
// The native bridge and the platform attributes. On the web every call falls back; with the shell's
// `window.Capacitor` the same calls reach its plugins, defensively.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { haptic, NATIVE_UA, nativeAuthPlatform, openAuthSession, platform, platformFromUserAgent, share, shellFor, statusBar } from "@/client/native";
import { themeBootstrap } from "@/ui/appearance";

type Plugins = Record<string, Record<string, ReturnType<typeof vi.fn>>>;
const root = document.documentElement;
const setPlatform = (p?: string) => (p ? (root.dataset.platform = p) : delete root.dataset.platform);
const capacitor = (plugins: Plugins) => Object.assign(window, { Capacitor: { Plugins: plugins } });

beforeEach(() => setPlatform());
afterEach(() => {
  Reflect.deleteProperty(window, "Capacitor");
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
  it("does nothing on the web, even when a bridge happens to exist", () => {
    const impact = vi.fn();
    capacitor({ Haptics: { impact } });
    haptic("impact");
    expect(impact).not.toHaveBeenCalled();
  });

  it("maps each kind onto the Haptics plugin in a native shell", async () => {
    setPlatform("ios");
    const h = { impact: vi.fn(), notification: vi.fn(), selectionStart: vi.fn(), selectionChanged: vi.fn(), selectionEnd: vi.fn() };
    capacitor({ Haptics: h });
    haptic("impact");
    haptic("success");
    haptic("warning");
    haptic("select");
    await vi.waitFor(() => expect(h.selectionEnd).toHaveBeenCalled());
    expect(h.impact).toHaveBeenCalledWith({ style: "MEDIUM" });
    expect(h.notification).toHaveBeenNthCalledWith(1, { type: "SUCCESS" });
    expect(h.notification).toHaveBeenNthCalledWith(2, { type: "WARNING" });
    expect(h.selectionStart).toHaveBeenCalled();
    expect(h.selectionChanged).toHaveBeenCalled();
  });

  it("never throws when the bridge, the plugin or the call is missing or fails", async () => {
    setPlatform("android");
    expect(() => haptic("impact")).not.toThrow();
    capacitor({});
    expect(() => haptic("success")).not.toThrow();
    capacitor({ Haptics: { impact: vi.fn(() => Promise.reject(new Error("no haptics engine"))) } });
    expect(() => haptic("impact")).not.toThrow();
    await Promise.resolve();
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

  it("hands the link to the system share sheet in a native shell", async () => {
    setPlatform("ios");
    const nativeShare = vi.fn(async () => undefined);
    capacitor({ Share: { share: nativeShare } });
    const nav = vi.fn();
    Object.assign(navigator, { share: nav });
    expect(await share(data)).toBe("shared");
    expect(nativeShare).toHaveBeenCalledWith(data);
    expect(nav).not.toHaveBeenCalled();
  });

  it("treats a rejected native share (the user dismissing it) as cancelled: no second share, no copy", async () => {
    setPlatform("android");
    const writeText = vi.fn(async () => undefined);
    const nav = vi.fn(async () => undefined);
    Object.assign(navigator, { share: nav, clipboard: { writeText } });
    capacitor({ Share: { share: vi.fn(async () => Promise.reject(new Error("Share canceled"))) } });
    expect(await share(data)).toBe("cancelled");
    expect(nav).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
  });

  it("falls back to navigator.share, then the clipboard, only when the native bridge is missing", async () => {
    setPlatform("ios");
    const nav = vi.fn(async () => undefined);
    Object.assign(navigator, { share: nav });
    capacitor({});
    expect(await share(data)).toBe("shared");
    expect(nav).toHaveBeenCalledWith(data);
    Reflect.deleteProperty(navigator, "share");
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    Reflect.deleteProperty(window, "Capacitor");
    expect(await share(data)).toBe("copied");
    expect(writeText).toHaveBeenCalledWith(data.url);
  });
});

describe("openAuthSession", () => {
  it("is unavailable on the web, even when a bridge happens to exist", async () => {
    const open = vi.fn();
    capacitor({ AuthSession: { open } });
    expect(nativeAuthPlatform()).toBeNull();
    expect(await openAuthSession("https://swipesort.net/api/auth/start")).toEqual({ kind: "unavailable" });
    expect(open).not.toHaveBeenCalled();
  });

  it("is unavailable in a shell without the plugin", async () => {
    setPlatform("ios");
    capacitor({});
    expect(nativeAuthPlatform()).toBeNull();
    expect(await openAuthSession("https://swipesort.net/api/auth/start?native=ios")).toEqual({ kind: "unavailable" });
  });

  it("opens the system browser session and resolves the callback URL", async () => {
    setPlatform("ios");
    const open = vi.fn(async () => ({ url: "swipesort://auth?code=abc" }));
    capacitor({ AuthSession: { open } });
    expect(nativeAuthPlatform()).toBe("ios");
    expect(await openAuthSession("https://swipesort.net/api/auth/start?native=ios")).toEqual({ kind: "callback", url: "swipesort://auth?code=abc" });
    expect(open).toHaveBeenCalledWith({ url: "https://swipesort.net/api/auth/start?native=ios" });
  });

  it("is cancelled when the session rejects (the user backed out) or returns nothing", async () => {
    setPlatform("android");
    capacitor({ AuthSession: { open: vi.fn(async () => Promise.reject(new Error("User cancelled"))) } });
    expect(await openAuthSession("https://swipesort.net/api/auth/start?native=android")).toEqual({ kind: "cancelled" });
    capacitor({ AuthSession: { open: vi.fn(async () => undefined) } });
    expect(await openAuthSession("https://swipesort.net/api/auth/start?native=android")).toEqual({ kind: "cancelled" });
  });
});

describe("statusBar", () => {
  it("does nothing on the web", () => {
    const setStyle = vi.fn();
    capacitor({ StatusBar: { setStyle } });
    statusBar("dark");
    expect(setStyle).not.toHaveBeenCalled();
  });

  it("asks for light text on a dark page and dark text on a light one", () => {
    setPlatform("ios");
    const setStyle = vi.fn();
    capacitor({ StatusBar: { setStyle } });
    statusBar("dark");
    statusBar("light");
    expect(setStyle.mock.calls).toEqual([[{ style: "DARK" }], [{ style: "LIGHT" }]]);
  });
});
