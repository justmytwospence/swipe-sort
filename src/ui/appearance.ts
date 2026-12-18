// Appearance preference: System (follow the OS), Light or Dark. Saved in this browser only.
// The same head script also marks the platform and shell (see PLATFORM_SNIPPET).
import { NATIVE_UA } from "@/client/native";

export type Theme = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export const THEMES: readonly Theme[] = ["system", "light", "dark"];
export const THEME_KEY = "swipesort:theme";
export const DARK_QUERY = "(prefers-color-scheme: dark)";
/** Browser chrome colour for each palette: the page background (`--bg`). */
export const THEME_COLORS: Record<ResolvedTheme, string> = { light: "#fafaf8", dark: "#141619" };

/** A stored or attribute value; anything unknown is System. */
export function parseTheme(value: string | null): Theme {
  return value === "light" || value === "dark" || value === "system" ? value : "system";
}

export function resolveTheme(mode: Theme, prefersDark: boolean): ResolvedTheme {
  return mode === "system" ? (prefersDark ? "dark" : "light") : mode;
}

/**
 * The platform half of the bootstrap: `data-platform` (web, or ios/android when the user agent carries
 * the native shells' `SwipeSortApp/<version> (<platform>)` token) and `data-shell` (native, pwa when
 * installed to the home screen, else browser). Components never read these; CSS skins on them and
 * `src/client/native.ts` is the only code that asks.
 */
const PLATFORM_SNIPPET = `var u="",sa=false;try{u=navigator.userAgent||""}catch(e){}var n=new RegExp(${JSON.stringify(NATIVE_UA.source)}).exec(u),pf=n?n[1]:"web";try{sa=!!(window.matchMedia&&window.matchMedia("(display-mode: standalone)").matches)||navigator.standalone===true}catch(e){}d.dataset.platform=pf;d.dataset.shell=pf!=="web"?"native":sa?"pwa":"browser";`;

/**
 * Runs in <head> before first paint: reads the saved choice and the OS preference (either may be
 * unavailable or throw), marks the root with the palette and the choice, and creates or updates the
 * one theme-color meta tag. It owns that tag rather than React: React 19 matches a hoisted <meta> by
 * its content, so a server-rendered tag changed here would be duplicated on hydration. Built only
 * from the constants above; nothing user-provided is interpolated.
 */
export const themeBootstrap = `(function(){var d=document.documentElement,m="system",k=false;try{var v=window.localStorage.getItem(${JSON.stringify(THEME_KEY)});if(v==="light"||v==="dark")m=v}catch(e){}try{k=!!(window.matchMedia&&window.matchMedia(${JSON.stringify(DARK_QUERY)}).matches)}catch(e){}var r=m==="system"?(k?"dark":"light"):m;d.dataset.theme=r;d.dataset.preference=m;${PLATFORM_SNIPPET}var c=document.querySelector('meta[name="theme-color"]');if(!c){c=document.createElement("meta");c.setAttribute("name","theme-color");document.head.appendChild(c)}c.setAttribute("content",r==="dark"?${JSON.stringify(THEME_COLORS.dark)}:${JSON.stringify(THEME_COLORS.light)})})();`;
