// @vitest-environment jsdom
// Installable app: manifest shape, service worker routing rules, and the install hint.
import { cleanup, render, screen } from "@testing-library/react";
import { existsSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import manifest from "@/app/manifest";
import { isIos } from "@/client/install";
import { THEME_COLORS } from "@/ui/appearance";
import { Wordmark } from "@/ui/Brand";
import { MARK_ROWS } from "@/ui/sortMark";

// The worker is a plain script (the package is ESM), so evaluate it with a stand-in `module`.
const swModule: { exports: Record<string, unknown> } = { exports: {} };
new Function("module", readFileSync("public/sw.js", "utf8"))(swModule);
const sw = swModule.exports as {
  isNeverCached: (p: string) => boolean;
  shouldHandle: (r: { method: string; mode: string; url: string }, origin: string) => boolean;
  PRECACHE: string[];
};
const nav = (url: string, method = "GET", mode = "navigate") => ({ method, mode, url });

describe("manifest", () => {
  const m = manifest();
  it("is a standalone app rooted at /", () => {
    expect(m).toMatchObject({ name: "SwipeSort", short_name: "SwipeSort", display: "standalone", start_url: "/", scope: "/" });
    expect(m.background_color).toBe(THEME_COLORS.light);
    expect(m.theme_color).toBe(THEME_COLORS.light);
  });
  it("lists 192, 512 and maskable icons that exist", () => {
    const sizes = (m.icons ?? []).map((i) => `${i.sizes}:${i.purpose}`);
    expect(sizes).toEqual(expect.arrayContaining(["192x192:any", "512x512:any", "512x512:maskable"]));
    for (const i of m.icons ?? []) expect(existsSync(`public${i.src}`)).toBe(true);
    expect(existsSync("src/app/apple-icon.png")).toBe(true);
    for (const [path, size] of [["public/icons/icon-192.png", 192], ["public/icons/icon-512.png", 512], ["public/icons/maskable-512.png", 512], ["src/app/apple-icon.png", 180]] as const) {
      const png = readFileSync(path);
      expect(png.readUInt32BE(16)).toBe(size);
      expect(png.readUInt32BE(20)).toBe(size);
    }
    expect(readFileSync("src/app/favicon.ico").readUInt16LE(4)).toBe(3);
  });

  it("uses descending ranked rows and shows no environment suffix in the wordmark", () => {
    const { container } = render(<Wordmark />);
    expect(screen.getByRole("link", { name: "SwipeSort home" }).textContent).toBe("SwipeSort");
    expect([...container.querySelectorAll("svg rect")].map((node) => Number(node.getAttribute("width")))).toEqual(MARK_ROWS.map((row) => row.width));
    const svg = readFileSync("src/app/icon.svg", "utf8");
    for (const { width } of MARK_ROWS) expect(svg).toContain(`width="${width}"`);
  });
});

describe("service worker", () => {
  it("never matches /api, /share or /t", () => {
    for (const p of ["/api/me", "/api/", "/api", "/share/abc", "/share", "/t/abc", "/t/save"]) expect(sw.isNeverCached(p)).toBe(true);
    for (const p of ["/", "/library", "/s/1", "/apipe", "/sharing", "/tiers"]) expect(sw.isNeverCached(p)).toBe(false);
  });
  it("handles only same-origin GET navigations outside those paths", () => {
    const o = "https://x.test";
    expect(sw.shouldHandle(nav("https://x.test/library"), o)).toBe(true);
    expect(sw.shouldHandle(nav("https://x.test/api/me"), o)).toBe(false);
    expect(sw.shouldHandle(nav("https://x.test/share/t"), o)).toBe(false);
    expect(sw.shouldHandle(nav("https://x.test/t/t"), o)).toBe(false);
    expect(sw.shouldHandle(nav("https://x.test/api/me", "GET", "cors"), o)).toBe(false);
    expect(sw.shouldHandle(nav("https://x.test/library", "POST"), o)).toBe(false);
    expect(sw.shouldHandle(nav("https://other.test/"), o)).toBe(false);
  });
  it("precaches only the offline page and icons, and stores no fetched responses", () => {
    expect(sw.PRECACHE.every((p) => p === "/offline.html" || p.startsWith("/icons/"))).toBe(true);
    expect(readFileSync("public/sw.js", "utf8")).not.toMatch(/cache\.put|\.put\(/);
  });
});

describe("install hint", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.resetModules();
  });
  async function mount(opts: { standalone: boolean; ua: string }) {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: opts.standalone && q.includes("standalone"), media: q, addEventListener() {}, removeEventListener() {} }));
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(opts.ua);
    const { InstallApp } = await import("@/ui/InstallApp");
    render(<InstallApp />);
  }
  const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1";
  const DESKTOP = "Mozilla/5.0 (X11; Linux x86_64) Chrome/120";
  it("shows Add to Home Screen steps on iOS", async () => {
    await mount({ standalone: false, ua: IPHONE });
    expect(screen.getByText(/Add to Home Screen/)).toBeTruthy();
  });
  it("is hidden when already standalone", async () => {
    await mount({ standalone: true, ua: IPHONE });
    expect(screen.queryByText(/Install the app/)).toBeNull();
  });
  it("is hidden where there is nothing to offer", async () => {
    await mount({ standalone: false, ua: DESKTOP });
    expect(screen.queryByText(/Install the app/)).toBeNull();
  });
  it("detects iPadOS", () => {
    expect(isIos("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)", 5)).toBe(true);
    expect(isIos("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)", 0)).toBe(false);
  });
});
