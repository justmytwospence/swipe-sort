// The one bridge to the native shells (docs/platforms.md, "Native layer"), and the only code that
// asks which platform it runs on. On the web every call falls back to something sensible; inside the
// iOS or Android shell the same call reaches a Capacitor plugin. There is no Capacitor dependency in
// the web bundle: the shell injects `window.Capacitor`, and every call into it is defensive, so a
// plugin that is missing or throws never breaks the page.

export type Platform = "web" | "ios" | "android";
export type Shell = "browser" | "pwa" | "native";
export type HapticKind = "select" | "success" | "warning" | "impact";
export type ShareData = { title?: string; text?: string; url: string };
/** How a share ended: a share sheet, the link on the clipboard, the user backing out, or nothing worked. */
export type ShareResult = "shared" | "copied" | "cancelled" | "failed";

/** The native shells append `SwipeSortApp/<version> (<platform>)` to the user agent. */
export const NATIVE_UA = /SwipeSortApp\/\S+ \((ios|android)\)/;

export function platformFromUserAgent(ua: string): Platform {
  const m = NATIVE_UA.exec(ua);
  return m ? (m[1] as Platform) : "web";
}

export function shellFor(platform: Platform, standalone: boolean): Shell {
  return platform !== "web" ? "native" : standalone ? "pwa" : "browser";
}

/** The platform this page runs on: the attribute the bootstrap set before paint, else the user agent. */
export function platform(): Platform {
  if (typeof document === "undefined") return "web";
  const set = document.documentElement.dataset.platform;
  if (set === "ios" || set === "android" || set === "web") return set;
  return typeof navigator === "undefined" ? "web" : platformFromUserAgent(navigator.userAgent);
}

type Plugin = Record<string, ((...args: never[]) => unknown) | undefined>;
type Bridge = { Plugins?: Record<string, Plugin | undefined> };

function plugin(name: string): Plugin | null {
  if (typeof window === "undefined") return null;
  const cap = (window as unknown as { Capacitor?: Bridge }).Capacitor;
  return cap?.Plugins?.[name] ?? null;
}

/** How a plugin call ended: there is no such plugin, it ran, or it rejected (an error, or the user backing out). */
type Outcome = "missing" | "ok" | "error";

/** Calls `Capacitor.Plugins[name][method](arg)`. Errors are swallowed but reported, so callers can tell them from a missing bridge. */
async function call(name: string, method: string, arg?: unknown): Promise<Outcome> {
  const p = plugin(name);
  const fn = p?.[method] as ((a?: unknown) => unknown) | undefined;
  if (!p || typeof fn !== "function") return "missing";
  try {
    await fn.call(p, arg);
    return "ok";
  } catch {
    return "error";
  }
}

/** A short tap for a choice, a result or a drag. Native only: browsers get nothing (iOS Safari has none). */
export function haptic(kind: HapticKind): void {
  if (platform() === "web") return;
  switch (kind) {
    case "select":
      void (async () => {
        if ((await call("Haptics", "selectionStart")) === "ok") {
          await call("Haptics", "selectionChanged");
          await call("Haptics", "selectionEnd");
        }
      })();
      return;
    case "success":
      void call("Haptics", "notification", { type: "SUCCESS" });
      return;
    case "warning":
      void call("Haptics", "notification", { type: "WARNING" });
      return;
    case "impact":
      void call("Haptics", "impact", { style: "MEDIUM" });
      return;
  }
}

async function copyLink(url: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(url);
    return true;
  } catch {
    return false;
  }
}

/**
 * Shares a link: the system share sheet in a native shell, `navigator.share` on a browser that has
 * it (phones, the PWA), otherwise the link goes on the clipboard.
 */
export async function share(data: ShareData): Promise<ShareResult> {
  if (platform() !== "web") {
    const out = await call("Share", "share", data);
    if (out === "ok") return "shared";
    // The sheet rejects when the user dismisses it (and on real faults): either way, do not share twice.
    if (out === "error") return "cancelled";
  }
  if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      await navigator.share(data);
      return "shared";
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return "cancelled";
      // Any other failure (not allowed here, no target): fall through to the clipboard.
    }
  }
  return (await copyLink(data.url)) ? "copied" : "failed";
}

/**
 * The native platform that can sign in through the system browser (the shell's `AuthSession`
 * plugin), or null: on the web, and in a shell without the plugin, sign-in is a plain redirect.
 */
export function nativeAuthPlatform(): Exclude<Platform, "web"> | null {
  const p = platform();
  if (p === "web") return null;
  return typeof plugin("AuthSession")?.open === "function" ? p : null;
}

/** How a system browser session ended: on the app's URL scheme, with the user backing out, or not at all (no shell). */
export type AuthSessionOutcome = { kind: "callback"; url: string } | { kind: "cancelled" } | { kind: "unavailable" };

/**
 * Opens `url` in the system browser session (ASWebAuthenticationSession, a Custom Tab), because the
 * providers reject embedded web views, and resolves with the `<scheme>://auth?…` URL it ended on.
 * A rejection is the user backing out (or the sheet failing): either way, stay on the page.
 */
export async function openAuthSession(url: string): Promise<AuthSessionOutcome> {
  if (!nativeAuthPlatform()) return { kind: "unavailable" };
  const p = plugin("AuthSession")!;
  try {
    const out = (await (p.open as (a: { url: string }) => unknown).call(p, { url })) as { url?: unknown } | undefined;
    return typeof out?.url === "string" ? { kind: "callback", url: out.url } : { kind: "cancelled" };
  } catch {
    return { kind: "cancelled" };
  }
}

/** Light or dark status bar text to match the page; native only (the web has theme-color). */
export function statusBar(theme: "light" | "dark"): void {
  if (platform() === "web") return;
  // The plugin names the style after the background it suits: DARK is light text.
  void call("StatusBar", "setStyle", { style: theme === "dark" ? "DARK" : "LIGHT" });
}
