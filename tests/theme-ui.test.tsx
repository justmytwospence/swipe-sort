// @vitest-environment jsdom
// Appearance: the before-paint bootstrap, the provider that follows the OS and other tabs, the two
// pickers, and the dark palette in globals.css.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import { useEffect } from "react";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DARK_QUERY, parseTheme, resolveTheme, THEME_COLORS, THEME_KEY, themeBootstrap } from "@/ui/appearance";
import { ThemePicker, ThemeProvider, useTheme } from "@/ui/Theme";

// ------------------------------------------------------------------ OS preference stand-in

type Media = { set: (dark: boolean) => void; listeners: Set<(e: { matches: boolean }) => void> };

/** A controllable `(prefers-color-scheme: dark)`; `null` removes matchMedia entirely. */
function mockMedia(initial: boolean | null): Media {
  const listeners = new Set<(e: { matches: boolean }) => void>();
  let dark = !!initial;
  if (initial === null) {
    Reflect.deleteProperty(window, "matchMedia");
  } else {
    window.matchMedia = ((query: string) => ({
      get matches() {
        return query === DARK_QUERY && dark;
      },
      media: query,
      onchange: null,
      addEventListener: (_: string, l: (e: { matches: boolean }) => void) => listeners.add(l),
      removeEventListener: (_: string, l: (e: { matches: boolean }) => void) => listeners.delete(l),
      addListener: (l: (e: { matches: boolean }) => void) => listeners.add(l),
      removeListener: (l: (e: { matches: boolean }) => void) => listeners.delete(l),
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  }
  return {
    listeners,
    set(v) {
      dark = v;
      act(() => listeners.forEach((l) => l({ matches: v })));
    },
  };
}

const root = () => document.documentElement;
const meta = () => document.querySelectorAll('meta[name="theme-color"]');
const boot = () => new Function(themeBootstrap)();
const storageEvent = (key: string | null, newValue: string | null) =>
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key, newValue, storageArea: window.localStorage }));
  });

function Probe() {
  const { mode, resolved } = useTheme();
  return <output data-testid="probe">{`${mode} ${resolved}`}</output>;
}
const probe = () => screen.getByTestId("probe").textContent;

const original = window.matchMedia;
beforeEach(() => {
  window.localStorage.clear();
  delete root().dataset.theme;
  delete root().dataset.preference;
  meta().forEach((m) => m.remove());
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  if (original) window.matchMedia = original;
  else Reflect.deleteProperty(window, "matchMedia");
});

// ------------------------------------------------------------------ pure helpers

describe("parseTheme and resolveTheme", () => {
  it("accepts the three modes and treats anything else as System", () => {
    expect(parseTheme("system")).toBe("system");
    expect(parseTheme("light")).toBe("light");
    expect(parseTheme("dark")).toBe("dark");
    for (const bad of [null, "", "Dark", "auto", "<script>"]) expect(parseTheme(bad)).toBe("system");
  });

  it("resolves System from the OS and keeps explicit choices", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });
});

// ------------------------------------------------------------------ before-paint bootstrap

describe("theme bootstrap", () => {
  it("is built only from constants", () => {
    expect(themeBootstrap).toContain(JSON.stringify(THEME_KEY));
    expect(themeBootstrap).toContain(JSON.stringify(DARK_QUERY));
    expect(themeBootstrap).not.toMatch(/\$\{|innerHTML|document\.write|eval\(/);
  });

  it("applies a saved choice over the OS and creates one theme-color tag", () => {
    mockMedia(false);
    window.localStorage.setItem(THEME_KEY, "dark");
    boot();
    expect(root().dataset.theme).toBe("dark");
    expect(root().dataset.preference).toBe("dark");
    expect(meta()).toHaveLength(1);
    expect(meta()[0].getAttribute("content")).toBe(THEME_COLORS.dark);
    // Running again reuses the tag.
    window.localStorage.setItem(THEME_KEY, "light");
    boot();
    expect(meta()).toHaveLength(1);
    expect(meta()[0].getAttribute("content")).toBe(THEME_COLORS.light);
  });

  it("follows the OS for System and for unknown stored values", () => {
    mockMedia(true);
    boot();
    expect([root().dataset.preference, root().dataset.theme]).toEqual(["system", "dark"]);
    window.localStorage.setItem(THEME_KEY, "sepia");
    boot();
    expect([root().dataset.preference, root().dataset.theme]).toEqual(["system", "dark"]);
    mockMedia(false);
    boot();
    expect(root().dataset.theme).toBe("light");
  });

  it("falls back to System and light when storage throws or matchMedia is missing", () => {
    mockMedia(null);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    expect(() => boot()).not.toThrow();
    expect([root().dataset.preference, root().dataset.theme]).toEqual(["system", "light"]);
    window.matchMedia = (() => {
      throw new Error("broken");
    }) as unknown as typeof window.matchMedia;
    expect(() => boot()).not.toThrow();
    expect(root().dataset.theme).toBe("light");
  });
});

// ------------------------------------------------------------------ provider

describe("ThemeProvider", () => {
  it("starts from the bootstrapped root", () => {
    mockMedia(false);
    window.localStorage.setItem(THEME_KEY, "dark");
    boot();
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    expect(probe()).toBe("dark dark");
  });

  it("boots System to the OS palette without a bootstrap, dark and light", () => {
    mockMedia(true);
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    expect(probe()).toBe("system dark");
    expect(root().dataset.theme).toBe("dark");
    expect(meta()[0].getAttribute("content")).toBe(THEME_COLORS.dark);
    cleanup();
    delete root().dataset.theme;
    mockMedia(false);
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    expect(probe()).toBe("system light");
  });

  it("reads valid and ignores invalid stored values", () => {
    mockMedia(false);
    window.localStorage.setItem(THEME_KEY, "light");
    const { unmount } = render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    expect(probe()).toBe("light light");
    unmount();
    delete root().dataset.theme;
    window.localStorage.setItem(THEME_KEY, "neon");
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    expect(probe()).toBe("system light");
  });

  it("explicit choices override OS changes; System follows them live", () => {
    const media = mockMedia(false);
    window.localStorage.setItem(THEME_KEY, "light");
    render(
      <ThemeProvider>
        <Probe />
        <ThemePicker />
      </ThemeProvider>,
    );
    media.set(true);
    expect(probe()).toBe("light light");
    expect(root().dataset.theme).toBe("light");

    fireEvent.click(screen.getByRole("radio", { name: "System" }));
    expect(probe()).toBe("system dark");
    expect(root().dataset.theme).toBe("dark");
    expect(window.localStorage.getItem(THEME_KEY)).toBe("system");
    media.set(false);
    expect(probe()).toBe("system light");
    expect(meta()[0].getAttribute("content")).toBe(THEME_COLORS.light);

    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(probe()).toBe("dark dark");
    media.set(false);
    expect(probe()).toBe("dark dark");
  });

  it("saves only explicit choices", () => {
    const media = mockMedia(false);
    const save = vi.spyOn(Storage.prototype, "setItem");
    render(
      <ThemeProvider>
        <Probe />
        <ThemePicker />
      </ThemeProvider>,
    );
    media.set(true);
    storageEvent(THEME_KEY, null);
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(THEME_KEY, "light");
  });

  it("keeps working in memory when storage reads and writes throw", () => {
    mockMedia(false);
    const denied = () => {
      throw new DOMException("denied", "SecurityError");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(denied);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(denied);
    render(
      <ThemeProvider>
        <Probe />
        <ThemePicker />
      </ThemeProvider>,
    );
    expect(probe()).toBe("system light");
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(probe()).toBe("dark dark");
    expect(root().dataset.theme).toBe("dark");
    expect((screen.getByRole("radio", { name: "Dark" }) as HTMLInputElement).checked).toBe(true);
  });

  it("follows choices made in other tabs, including cleared storage, and ignores other keys", () => {
    mockMedia(true);
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    expect(probe()).toBe("system dark");
    window.localStorage.setItem(THEME_KEY, "light");
    storageEvent(THEME_KEY, "light");
    expect(probe()).toBe("light light");
    window.localStorage.setItem("other", "x");
    storageEvent("other", "x");
    expect(probe()).toBe("light light");
    window.localStorage.clear();
    storageEvent(null, null);
    expect(probe()).toBe("system dark");
    expect(root().dataset.preference).toBe("system");
  });

  it("removes its OS and storage listeners on unmount", () => {
    const media = mockMedia(false);
    const off = vi.spyOn(window, "removeEventListener");
    const { unmount } = render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    expect(media.listeners.size).toBe(1);
    unmount();
    expect(media.listeners.size).toBe(0);
    expect(off.mock.calls.some((call) => String(call[0]) === "storage")).toBe(true);
    window.localStorage.setItem(THEME_KEY, "dark");
    storageEvent(THEME_KEY, "dark");
    expect(root().dataset.theme).toBe("light");
  });

  it("changes theme without remounting page or portal children", () => {
    mockMedia(false);
    const mounts = { page: 0, portal: 0 };
    function Page() {
      useEffect(() => void mounts.page++, []);
      return <p data-testid="page">page</p>;
    }
    function Portalled() {
      useEffect(() => void mounts.portal++, []);
      return createPortal(<div data-testid="portal">portal</div>, document.body);
    }
    const Typed = () => <input aria-label="Draft" defaultValue="" />;
    render(
      <ThemeProvider>
        <ThemePicker />
        <Page />
        <Portalled />
        <Typed />
      </ThemeProvider>,
    );
    const page = screen.getByTestId("page");
    const portal = screen.getByTestId("portal");
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "kept" } });
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    expect(mounts).toEqual({ page: 1, portal: 1 });
    expect(screen.getByTestId("page")).toBe(page);
    expect(screen.getByTestId("portal")).toBe(portal);
    expect((screen.getByLabelText("Draft") as HTMLInputElement).value).toBe("kept");
  });
});

// ------------------------------------------------------------------ pickers

describe("ThemePicker", () => {
  it("full: a labelled native radio group with System, Light and Dark", () => {
    mockMedia(false);
    render(
      <ThemeProvider>
        <ThemePicker />
      </ThemeProvider>,
    );
    const group = screen.getByRole("radiogroup", { name: "Theme" });
    const radios = within(group).getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((r) => r.closest("label")!.textContent)).toEqual(["System", "Light", "Dark"]);
    expect(new Set(radios.map((r) => r.name)).size).toBe(1);
    expect(radios.map((r) => r.checked)).toEqual([true, false, false]);
    expect(group.querySelectorAll("svg")).toHaveLength(3);
    fireEvent.click(radios[2]);
    expect(radios.map((r) => r.checked)).toEqual([false, false, true]);
  });

  it("compact: a labelled native select with the same options", () => {
    mockMedia(true);
    render(
      <ThemeProvider>
        <Probe />
        <ThemePicker compact />
      </ThemeProvider>,
    );
    const select = screen.getByRole("combobox", { name: "Theme" }) as HTMLSelectElement;
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([
      ["system", "System"],
      ["light", "Light"],
      ["dark", "Dark"],
    ]);
    expect(select.value).toBe("system");
    fireEvent.change(select, { target: { value: "light" } });
    expect(probe()).toBe("light light");
    expect(window.localStorage.getItem(THEME_KEY)).toBe("light");
    expect(select.value).toBe("light");
  });

  it("is safe without a provider (isolated component tests)", () => {
    render(<ThemePicker />);
    expect(() => fireEvent.click(screen.getByRole("radio", { name: "Dark" }))).not.toThrow();
    expect(root().dataset.theme).toBeUndefined();
  });
});

// ------------------------------------------------------------------ palette

describe("dark palette", () => {
  const css = readFileSync("src/app/globals.css", "utf8");
  const block = (selector: string) => {
    const start = css.indexOf(`${selector} {`);
    expect(start).toBeGreaterThanOrEqual(0);
    const body = css.slice(start, css.indexOf("\n}", start));
    return new Map([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  };

  it("defines the specified dark tokens and color-scheme", () => {
    const dark = block(':root[data-theme="dark"]');
    const want: Record<string, string> = {
      "--bg": "#141619",
      "--bg-1": "#1c1f24",
      "--bg-2": "#272b32",
      "--bg-3": "#333842",
      "--line": "#303640",
      "--line-2": "#414854",
      "--line-3": "#747e8c",
      "--ink": "#f3f5f8",
      "--ink-2": "#c2cad5",
      "--ink-3": "#a3afbf",
      "--accent": "#91afff",
      "--accent-hover": "#b0c6ff",
      "--accent-soft": "#233660",
      "--on-accent": "#101a34",
      "--danger": "#ff96a2",
      "--ok": "#76dbaf",
      "--warn": "#ffb472",
      "--danger-soft": "#46232d",
      "--chart-1": "#b8c9e7",
      "--chart-2": "#ffb472",
      "--chart-3": "#76dbaf",
      "--chart-4": "#ceadff",
      "--chart-5": "#efd074",
      "--chart-6": "#ff96a2",
      "--chart-early": "#92a0b4",
      "--chart-outline": "#141619",
    };
    for (const [k, v] of Object.entries(want)) expect([k, dark.get(k)]).toEqual([k, v]);
    expect(css).toMatch(/:root\[data-theme="dark"\] \{\n {2}color-scheme: dark;/);
    expect(THEME_COLORS).toEqual({ light: block(":root").get("--bg"), dark: dark.get("--bg") });
  });

  it("keeps the light series and overrides every light-only colour token in dark", () => {
    const light = block(":root");
    const dark = block(':root[data-theme="dark"]');
    expect(["--chart-1", "--chart-2", "--chart-3", "--chart-4", "--chart-5", "--chart-6"].map((k) => light.get(k))).toEqual(["#415064", "#ac4900", "#126646", "#7a4fb0", "#8a6d00", "#a3324a"]);
    // Palette-independent: pastel tiers with dark ink, and colours used over cover art.
    const shared = /^--(t-[SABCDF]|tier-ink|tier-rule|tier-selected|on-cover|cover-fallback|over-cover)$/;
    const literal = /#[0-9a-f]{3,8}\b|rgba?\(/i;
    const missing = [...light].filter(([k, v]) => literal.test(v) && !shared.test(k) && !dark.has(k)).map(([k]) => k);
    expect(missing).toEqual([]);
  });

  it("leaves no literal colours in component styles outside the tokens", () => {
    const literal = /#[0-9a-f]{3,8}\b|rgba?\(/i;
    const outside = css.slice(css.indexOf("\n}", css.indexOf(':root[data-theme="dark"] {')));
    expect(outside.split("\n").filter((line) => literal.test(line))).toEqual([]);
    const files = readdirSync("src/ui").filter((f) => f.endsWith(".css"));
    const found = files.flatMap((f) =>
      readFileSync(`src/ui/${f}`, "utf8")
        .split("\n")
        .filter((line) => literal.test(line))
        .map((line) => [f, line.trim()]),
    );
    // The landing sample's cover background is part of its static artwork.
    expect(found).toEqual([["landing.css", "background: #111111;"]]);
  });
});
