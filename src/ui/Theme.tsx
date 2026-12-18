"use client";
// The appearance preference at run time. The root element is the store: the <head> bootstrap
// (`themeBootstrap`) marks it before first paint, and this provider reads it after hydration, follows
// OS changes while System is chosen and choices made in other tabs, and applies the user's choice.
import { createContext, useContext, useEffect, useId, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import { statusBar } from "@/client/native";
import { DARK_QUERY, parseTheme, resolveTheme, THEME_COLORS, THEME_KEY, THEMES, type ResolvedTheme, type Theme } from "./appearance";

export type ThemeState = { mode: Theme; resolved: ResolvedTheme; setMode: (mode: Theme) => void };

/** What the server renders, and what a component sees without a provider (isolated tests). */
const SERVER_SNAPSHOT = "system|light";
const ThemeContext = createContext<ThemeState>({ mode: "system", resolved: "light", setMode: () => {} });

function readStored(): Theme {
  try {
    return parseTheme(window.localStorage.getItem(THEME_KEY));
  } catch {
    return "system";
  }
}

function darkQuery(): MediaQueryList | null {
  try {
    return typeof window.matchMedia === "function" ? window.matchMedia(DARK_QUERY) : null;
  } catch {
    return null;
  }
}

/** Mark the root with the palette and the choice, and keep the browser chrome colour in step. */
function apply(mode: Theme): void {
  const root = document.documentElement;
  const resolved = resolveTheme(mode, darkQuery()?.matches ?? false);
  root.dataset.theme = resolved;
  root.dataset.preference = mode;
  let meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.setAttribute("name", "theme-color");
    document.head.appendChild(meta);
  }
  meta.setAttribute("content", THEME_COLORS[resolved]);
}

function snapshot(): string {
  const root = document.documentElement;
  const mode = parseTheme(root.dataset.preference ?? null);
  const resolved: ResolvedTheme = root.dataset.theme === "dark" ? "dark" : "light";
  return `${mode}|${resolved}`;
}

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

/** An explicit choice: saved when storage allows, applied either way. */
function setMode(mode: Theme): void {
  try {
    window.localStorage.setItem(THEME_KEY, mode);
  } catch {
    /* storage unavailable: the choice lasts for this page */
  }
  apply(mode);
  notify();
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  // Without the bootstrap (it did not run), start from what is saved.
  if (!document.documentElement.dataset.theme) apply(readStored());
  const mq = darkQuery();
  const onMedia = () => {
    if (parseTheme(document.documentElement.dataset.preference ?? null) !== "system") return;
    apply("system");
    notify();
  };
  const onStorage = (e: StorageEvent) => {
    // A choice made in another tab, or storage cleared there (key is null).
    if (e.key !== null && e.key !== THEME_KEY) return;
    let local: Storage | null = null;
    try {
      local = window.localStorage;
    } catch {
      return;
    }
    if (e.storageArea && e.storageArea !== local) return;
    apply(readStored());
    notify();
  };
  if (mq?.addEventListener) mq.addEventListener("change", onMedia);
  else mq?.addListener?.(onMedia);
  window.addEventListener("storage", onStorage);
  onChange();
  return () => {
    listeners.delete(onChange);
    if (mq?.removeEventListener) mq.removeEventListener("change", onMedia);
    else mq?.removeListener?.(onMedia);
    window.removeEventListener("storage", onStorage);
  };
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const snap = useSyncExternalStore(subscribe, snapshot, () => SERVER_SNAPSHOT);
  const value = useMemo<ThemeState>(() => {
    const [mode, resolved] = snap.split("|") as [Theme, ResolvedTheme];
    return { mode, resolved, setMode };
  }, [snap]);
  // In the native shells the status bar text follows the page's palette (the web has theme-color).
  useEffect(() => statusBar(value.resolved), [value.resolved]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export const useTheme = () => useContext(ThemeContext);

const OPTIONS: Record<Theme, { label: string; Icon: LucideIcon }> = {
  system: { label: "System", Icon: Monitor },
  light: { label: "Light", Icon: Sun },
  dark: { label: "Dark", Icon: Moon },
};

/** Theme choice: a radio group (Account), or a compact labelled select (signed-out footer). */
export function ThemePicker({ compact = false }: { compact?: boolean }) {
  const { mode, setMode } = useTheme();
  const name = useId();
  if (compact) {
    const { Icon } = OPTIONS[mode];
    return (
      <label className="theme-select">
        <Icon size={15} aria-hidden />
        <span>Theme</span>
        <select className="select" value={mode} onChange={(e) => setMode(parseTheme(e.target.value))}>
          {THEMES.map((t) => (
            <option key={t} value={t}>
              {OPTIONS[t].label}
            </option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <div className="seg theme-seg" role="radiogroup" aria-label="Theme">
      {THEMES.map((t) => {
        const { label, Icon } = OPTIONS[t];
        return (
          <label key={t} className="theme-opt">
            <input type="radio" name={name} value={t} checked={mode === t} onChange={() => setMode(t)} />
            <span className="theme-face">
              <Icon size={16} aria-hidden />
              {label}
            </span>
          </label>
        );
      })}
    </div>
  );
}
