// The one bridge to the native shells (docs/platforms.md, "Native layer"), and the only code that
// asks which platform it runs on. On the web every call falls back to something sensible; inside the
// iOS or Android app the same call becomes a message to the app's script message handler
// (`window.webkit.messageHandlers.swipesort`, docs/native-bridge.md). Every call into it is
// defensive, so an app without the handler, or one that rejects, never breaks the page.

export type Platform = "web" | "ios" | "android";
export type Shell = "browser" | "pwa" | "native";
export type HapticKind = "select" | "success" | "warning" | "impact";
export type ShareData = { title?: string; text?: string; url: string };
/** How a share ended: a share sheet, the link on the clipboard, the user backing out, or nothing worked. */
export type ShareResult = "shared" | "copied" | "cancelled" | "failed";

/** The native apps append `SwipeSortApp/<version> (<platform>)` to the user agent. */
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

type Handler = { postMessage(message: unknown): unknown };

/** The app's script message handler (a `WKScriptMessageHandlerWithReply`), when the page runs inside it. */
function handler(): Handler | null {
  if (typeof window === "undefined") return null;
  const h = (window as unknown as { webkit?: { messageHandlers?: { swipesort?: Handler } } }).webkit?.messageHandlers?.swipesort;
  return h && typeof h.postMessage === "function" ? h : null;
}

/** How a message to the app ended: there is no app to hear it, it replied, or it rejected (an error, or the user backing out). */
export type NativeReply = { kind: "missing" } | { kind: "ok"; reply: unknown } | { kind: "error" };

/**
 * Posts a `{type, …}` message to the app and resolves with its reply (docs/native-bridge.md). Errors
 * are swallowed but reported, so callers can tell them from a missing app.
 */
export async function postNative(message: { type: string } & Record<string, unknown>): Promise<NativeReply> {
  const h = handler();
  if (!h) return { kind: "missing" };
  try {
    return { kind: "ok", reply: (await h.postMessage(message)) ?? null };
  } catch {
    return { kind: "error" };
  }
}

/** A short tap for a choice, a result or a drag. Native only: browsers get nothing (iOS Safari has none). */
export function haptic(kind: HapticKind): void {
  if (platform() === "web") return;
  void postNative({ type: "haptic", kind });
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
    const out = await postNative({ type: "share", ...data });
    if (out.kind === "ok") return out.reply === "shared" ? "shared" : "cancelled";
    // A rejected sheet is the user dismissing it or a real fault: either way, do not share twice.
    if (out.kind === "error") return "cancelled";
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
 * The native platform that can sign in through the system browser (the app's `authSession`
 * message), or null: on the web, and in an app without the message handler, sign-in is a plain redirect.
 */
export function nativeAuthPlatform(): Exclude<Platform, "web"> | null {
  const p = platform();
  if (p === "web") return null;
  return handler() ? p : null;
}

/** The URL scheme the server sends the app back on: the same rule as the server's default (`APP_ORIGIN`). */
export function nativeScheme(): string {
  return typeof window !== "undefined" && window.location.hostname.startsWith("staging.") ? "swipesort-staging" : "swipesort";
}

/** How a system browser session ended: on the app's URL scheme, with the user backing out, or not at all (no shell). */
export type AuthSessionOutcome = { kind: "callback"; url: string } | { kind: "cancelled" } | { kind: "unavailable" };

/**
 * Opens `url` in the system browser session (ASWebAuthenticationSession, a Custom Tab), because the
 * providers reject embedded web views, and resolves with the `<scheme>://auth?…` URL it ended on.
 * `{cancelled: true}`, a rejection or no URL is the user backing out (or the sheet failing): either
 * way, stay on the page.
 */
export async function openAuthSession(url: string): Promise<AuthSessionOutcome> {
  if (!nativeAuthPlatform()) return { kind: "unavailable" };
  const out = await postNative({ type: "authSession", url, scheme: nativeScheme() });
  const reply = out.kind === "ok" ? (out.reply as { url?: unknown } | null) : null;
  return typeof reply?.url === "string" ? { kind: "callback", url: reply.url } : { kind: "cancelled" };
}

/** Light or dark status bar text to match the page; native only (the web has theme-color). */
export function statusBar(theme: "light" | "dark"): void {
  if (platform() === "web") return;
  void postNative({ type: "theme", theme });
}
