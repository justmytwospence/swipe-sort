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

/** Calls `Capacitor.Plugins[name][method](arg)`. True when the call was made; errors are swallowed. */
async function call(name: string, method: string, arg?: unknown): Promise<boolean> {
  const p = plugin(name);
  const fn = p?.[method] as ((a?: unknown) => unknown) | undefined;
  if (!p || typeof fn !== "function") return false;
  try {
    await fn.call(p, arg);
    return true;
  } catch {
    return false;
  }
}

/** A short tap for a choice, a result or a drag. Native only: browsers get nothing (iOS Safari has none). */
export function haptic(kind: HapticKind): void {
  if (platform() === "web") return;
  switch (kind) {
    case "select":
      void (async () => {
        if (await call("Haptics", "selectionStart")) {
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
  if (platform() !== "web" && (await call("Share", "share", data))) return "shared";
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
 * Opens a sign-in page. A browser leaves the page in the same window, as sign-in always has. The
 * native shells open the system browser session (ASWebAuthenticationSession, a Custom Tab), because
 * the providers reject embedded web views; the shell then returns through its URL scheme.
 */
export async function openAuthSession(url: string): Promise<void> {
  if (platform() !== "web" && (await call("AuthSession", "open", { url }))) return;
  window.location.assign(url);
}
