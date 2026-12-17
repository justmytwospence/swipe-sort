"use client";
// Installing the app: registers the service worker and remembers the browser's install prompt.
import { useSyncExternalStore } from "react";

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
let deferred: InstallEvent | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Running as an installed app (display-mode standalone, or iOS's `navigator.standalone`). */
export function isStandalone(): boolean {
  try {
    if ((navigator as Navigator & { standalone?: boolean }).standalone === true) return true;
    return typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches;
  } catch {
    return false;
  }
}

/** iPhone, iPad or iPadOS (which reports as a Mac with a touch screen). */
export function isIos(ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints): boolean {
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
}

/** Call once from the client shell: register the worker and catch `beforeinstallprompt`. */
let started = false;
export function startInstall(): void {
  if (typeof window === "undefined" || started) return;
  started = true;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e as InstallEvent;
    emit();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    emit();
  });
  if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
    void navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => {});
  }
}

export type InstallState = "standalone" | "prompt" | "ios" | "none";

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
function snapshot(): InstallState {
  if (isStandalone()) return "standalone";
  if (deferred) return "prompt";
  return isIos() ? "ios" : "none";
}

/** What the install row should offer; "standalone" on the server so nothing flashes in. */
export function useInstallState(): InstallState {
  return useSyncExternalStore(subscribe, snapshot, () => "standalone");
}

export async function promptInstall(): Promise<void> {
  const e = deferred;
  if (!e) return;
  deferred = null;
  emit();
  await e.prompt();
  await e.userChoice.catch(() => {});
}
