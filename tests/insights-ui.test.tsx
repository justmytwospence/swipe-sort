// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { Action, Entity, EntityEstimate, EntityKey } from "@/domain/types";
import { rankHistory, type HistoryInput } from "@/engine/history";
import { setStoreAccount, type ShelfSnapshot } from "@/client/store";
import { CHART_IDS, Insights, parseChart, type ChartId } from "@/ui/Insights";
import { THEME_KEY } from "@/ui/appearance";
import { ThemePicker, ThemeProvider } from "@/ui/Theme";
import { FakeServer, installDomPolyfills, KEYS, makeSnapshot } from "./ui-support";

// ------------------------------------------------------------------ navigation stand-in
// An in-memory browser history behind next/navigation, so deep links and back/forward can be driven.

const nav = vi.hoisted(() => {
  const state = { entries: ["/"], at: 0, listeners: new Set<() => void>(), params: new Map<string, URLSearchParams>() };
  const url = () => new URL(state.entries[state.at], "http://localhost");
  const emit = () => state.listeners.forEach((l) => l());
  return {
    state,
    reset(to: string) {
      state.entries = [to];
      state.at = 0;
      emit();
    },
    current: () => state.entries[state.at],
    search() {
      const key = url().search;
      let p = state.params.get(key);
      if (!p) state.params.set(key, (p = new URLSearchParams(key)));
      return p;
    },
    path: () => url().pathname,
    subscribe(fn: () => void) {
      state.listeners.add(fn);
      return () => void state.listeners.delete(fn);
    },
    push: vi.fn((href: string, _opts?: unknown) => {
      state.entries = [...state.entries.slice(0, state.at + 1), href];
      state.at++;
      emit();
    }),
    replace: vi.fn((href: string, _opts?: unknown) => {
      state.entries[state.at] = href;
      emit();
    }),
    back() {
      if (state.at > 0) state.at--;
      emit();
    },
    forward() {
      if (state.at < state.entries.length - 1) state.at++;
      emit();
    },
  };
});

vi.mock("next/navigation", () => ({
  useSearchParams: () => useSyncExternalStore(nav.subscribe, nav.search, nav.search),
  usePathname: () => useSyncExternalStore(nav.subscribe, nav.path, nav.path),
  useRouter: () => ({ push: nav.push, replace: nav.replace, back: nav.back, forward: nav.forward, refresh: () => {}, prefetch: () => {} }),
}));
// The app shell (rail, sync, account) is not under test here.
vi.mock("@/ui/Shell", () => ({ Shell: ({ children }: { children: ReactNode }) => <>{children}</> }));

// jsdom has no layout, so the virtualizer would render no rows: render them all.
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 64, size: 64, end: (index + 1) * 64 })),
    getTotalSize: () => count * 64,
    options: { scrollMargin: 0 },
  }),
}));

installDomPolyfills();

// ------------------------------------------------------------------ layout stand-ins
// jsdom has no layout: every element reports the size `layout` gives it, and the ResizeObserver
// stand-in delivers those sizes when a test resizes the pane.

type Size = { width: number; height: number };
let layout: (el: Element) => Size = () => ({ width: 0, height: 0 });

/** A pane of `w`×`h`: the stage is the pane less the header, plots the stage less toolbars. */
function pane(w: number, h: number, o: { plot?: Size } = {}) {
  layout = (el) => {
    if (el.classList.contains("insights-root")) return { width: w, height: h };
    if (el.classList.contains("ins-stage")) return { width: w - 48, height: h - 56 };
    if (el.classList.contains("rh")) return { width: w - 48, height: h - 56 };
    if (el.classList.contains("ins-plot") || el.classList.contains("rh-chart")) return o.plot ?? { width: w - 48, height: h - 160 };
    return { width: w, height: 0 };
  };
}

class MockResizeObserver {
  static all = new Set<MockResizeObserver>();
  els = new Set<Element>();
  constructor(public cb: ResizeObserverCallback) {
    MockResizeObserver.all.add(this);
  }
  observe(el: Element) {
    this.els.add(el);
  }
  unobserve(el: Element) {
    this.els.delete(el);
  }
  disconnect() {
    this.els.clear();
    MockResizeObserver.all.delete(this);
  }
}

/** Resize the pane and let every observer see it, as the browser would. */
function resize(w: number, h: number, o: { plot?: Size } = {}) {
  pane(w, h, o);
  act(() => {
    for (const ro of [...MockResizeObserver.all])
      for (const el of ro.els) ro.cb([{ target: el, contentRect: { ...layout(el), x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0 } } as unknown as ResizeObserverEntry], ro as unknown as ResizeObserver);
  });
}

class MockWorker {
  static all: MockWorker[] = [];
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  posted: HistoryInput[] = [];
  terminated = false;
  constructor() {
    MockWorker.all.push(this);
  }
  postMessage(m: HistoryInput) {
    this.posted.push(m);
  }
  terminate() {
    this.terminated = true;
  }
  answer() {
    act(() => this.onmessage?.({ data: { points: rankHistory(this.posted[0]) } } as MessageEvent));
  }
}

beforeEach(() => {
  MockWorker.all = [];
  MockResizeObserver.all.clear();
  vi.stubGlobal("Worker", MockWorker);
  vi.stubGlobal("ResizeObserver", MockResizeObserver);
  vi.stubGlobal("fetch", new FakeServer().fetch);
  pane(1000, 700);
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: function (this: Element) { return layout(this).width; } });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: function (this: Element) { return layout(this).height; } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  nav.push.mockClear();
  nav.replace.mockClear();
});

const win = (a: string, b: string): Action => ({ t: "judge", a, b, r: "a" });
const chain = (): Action[] => KEYS.slice(0, -1).map((k, i) => win(k, KEYS[i + 1]));
/** Two three-way loops: 1 > 2 > 3 > 1 and 4 > 5 > 6 > 4, joined by 3 > 4. */
const loops = (): Action[] => [win("b:1", "b:2"), win("b:2", "b:3"), win("b:3", "b:1"), win("b:4", "b:5"), win("b:5", "b:6"), win("b:6", "b:4"), win("b:3", "b:4")];

function Harness(p: { actions?: Action[]; chart?: ChartId; onInspect?: () => void }) {
  const [chart, setChart] = useState<ChartId>(p.chart ?? "history");
  return <Insights snap={makeSnapshot({ actions: p.actions ?? chain() })} chart={chart} onChartChange={setChart} onInspect={p.onInspect ?? vi.fn()} onCompare={vi.fn()} onStart={vi.fn()} />;
}

const plot = () => screen.getByTestId("ins-plot");
const svgSize = (svg: Element) => [Number(svg.getAttribute("width")), Number(svg.getAttribute("height"))];
const pagerText = (label: string) => within(screen.getByRole("navigation", { name: label })).getByText(/of/).textContent;

// ------------------------------------------------------------------ tests

describe("parseChart", () => {
  it("accepts the five charts and falls back to history", () => {
    for (const c of CHART_IDS) expect(parseChart(c)).toBe(c);
    expect(CHART_IDS).toEqual(["history", "uncertainty", "top", "loops", "ranges"]);
    expect(parseChart(null)).toBe("history");
    expect(parseChart("")).toBe("history");
    expect(parseChart("bogus")).toBe("history");
    expect(parseChart("HISTORY")).toBe("history");
  });
});

describe("Insights layout", () => {
  it("fills the pane as a grid with no page scroll", () => {
    const { container } = render(<Harness />);
    const root = container.querySelector(".insights-root")!;
    expect(root.classList.contains("view-scroll")).toBe(false);
    expect(container.querySelector(".view-scroll")).toBeNull();
    expect(root.querySelectorAll(":scope > header, :scope > section")).toHaveLength(2);
  });

  it("shows five chart links on a wide pane and a select with previous and next below 680px", () => {
    render(<Harness />);
    const tabs = screen.getByRole("navigation", { name: "Charts" });
    const links = within(tabs).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual(["History", "Uncertainty", "Top N", "Loops", "Ranges"]);
    expect(links.map((l) => l.getAttribute("href"))).toEqual(CHART_IDS.map((c) => `?view=insights&chart=${c}`));
    expect(links[0].getAttribute("aria-current")).toBe("page");
    expect(screen.queryByRole("combobox", { name: "Chart" })).toBeNull();
    fireEvent.click(links[3]);
    expect(within(tabs).getByRole("link", { name: "Loops" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("heading", { name: "Comparison loops" })).toBeTruthy();

    resize(679, 700);
    expect(screen.queryByRole("navigation", { name: "Charts" })).toBeNull();
    const select = screen.getByRole("combobox", { name: "Chart" }) as HTMLSelectElement;
    expect(select.value).toBe("loops");
    expect([...select.options].map((o) => o.textContent)).toEqual(["History", "Uncertainty", "Top N", "Loops", "Ranges"]);
    fireEvent.click(screen.getByRole("button", { name: "Next chart" }));
    expect(select.value).toBe("ranges");
    fireEvent.click(screen.getByRole("button", { name: "Next chart" }));
    expect(select.value).toBe("history");
    fireEvent.click(screen.getByRole("button", { name: "Previous chart" }));
    expect(select.value).toBe("ranges");
  });
});

describe("Chart sizing and pagination", () => {
  it("history: the graph takes the measured plot and the panel moves into Details when the pane narrows", () => {
    pane(1000, 700, { plot: { width: 640, height: 420 } });
    const { container } = render(<Harness />);
    MockWorker.all[0].answer();
    const svg = container.querySelector(".rh-chart svg")!;
    expect(svgSize(svg)).toEqual([640, 420]);
    expect(screen.getByRole("complementary", { name: "Decision details" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull();

    // The inspector opens: the pane narrows and the chart redraws to fit.
    resize(600, 500, { plot: { width: 552, height: 260 } });
    expect(svgSize(container.querySelector(".rh-chart svg")!)).toEqual([552, 260]);
    expect(screen.queryByRole("complementary", { name: "Decision details" })).toBeNull();
    expect(screen.getByText("Decision 5")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(within(screen.getByRole("dialog", { name: "Rank history details" })).getByRole("list", { name: "Tracked books at this decision" })).toBeTruthy();
    // The scrubber is still keyboard-operable.
    expect((screen.getByLabelText("Scrub through decisions") as HTMLInputElement).type).toBe("range");
    expect(MockWorker.all).toHaveLength(1);
  });

  it("uncertainty: the scatter and its canvas take the measured plot and follow resizes", () => {
    pane(1000, 700, { plot: { width: 900, height: 480 } });
    const { container } = render(<Harness chart="uncertainty" />);
    const svg = () => within(plot()).getByRole("img");
    expect(svgSize(svg())).toEqual([900, 480]);
    expect(container.querySelector(".ins-legend")).toBeTruthy();
    resize(1000, 380, { plot: { width: 900, height: 200 } });
    expect(svgSize(svg())).toEqual([900, 200]);
    // Short pane: the legend moves into Details.
    expect(container.querySelector(".ins-tools .ins-legend")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(within(screen.getByRole("dialog", { name: "Rank uncertainty details" })).getByText("Little evidence")).toBeTruthy();
  });

  it("top N: pages hold as many 44px rows as fit, keep global ranks and search every row", () => {
    // axis 22 + cutoff 22 + three rows of 44
    pane(1000, 700, { plot: { width: 900, height: 44 + 3 * 44 } });
    render(<Harness chart="top" />);
    const ranks = () => within(plot()).getAllByRole("listitem").map((li) => li.querySelector(".ins-race-rank")!.textContent);
    expect(ranks()).toEqual(["1", "2", "3"]);
    expect(pagerText("Top N pages")).toBe("1–3 of 6");
    // The cutoff follows rank 3 even though rank 4 is on the next page.
    expect(within(plot()).getByLabelText("Top 3 cutoff")).toBeTruthy();
    fireEvent.click(within(screen.getByRole("navigation", { name: "Top N pages" })).getByRole("button", { name: "Next" }));
    expect(ranks()).toEqual(["4", "5", "6"]);
    expect(pagerText("Top N pages")).toBe("4–6 of 6");

    // Shorter: one row is the minimum, never zero.
    resize(1000, 300, { plot: { width: 900, height: 30 } });
    expect(ranks()).toHaveLength(1);
    expect(ranks()).toEqual(["4"]);

    // Taller: every row fits and the pager goes away.
    resize(1000, 900, { plot: { width: 900, height: 600 } });
    expect(ranks()).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(screen.queryByRole("navigation", { name: "Top N pages" })).toBeNull();

    fireEvent.change(screen.getByRole("searchbox", { name: "Find a book" }), { target: { value: "book 5" } });
    expect(ranks()).toEqual(["5"]);
    expect(screen.getByRole("button", { name: "Settle my top 3" })).toBeTruthy();
  });

  it("ranges: pages from the measured height with a fixed axis scale", () => {
    // axis 22 + two rows of 44
    pane(1000, 700, { plot: { width: 900, height: 22 + 2 * 44 + 10 } });
    const { container } = render(<Harness chart="ranges" />);
    const rows = () => [...plot().querySelectorAll<HTMLElement>("button.ins-rib-row")];
    const ticks = () => [...container.querySelectorAll(".ins-rib-axis i")].map((i) => `${i.textContent}@${(i as HTMLElement).style.left}`);
    const axis = ticks();
    expect(rows()).toHaveLength(2);
    expect(pagerText("Range pages")).toBe("1–2 of 6");
    const firstDot = rows()[0].querySelector<HTMLElement>(".ins-rib-dot")!.style.left;
    fireEvent.click(within(screen.getByRole("navigation", { name: "Range pages" })).getByRole("button", { name: "Next" }));
    expect(rows().map((r) => r.querySelector(".ins-rib-rank")!.textContent)).toEqual(["3", "4"]);
    expect(ticks()).toEqual(axis);
    expect(rows()[0].querySelector<HTMLElement>(".ins-rib-dot")!.style.left).not.toBe(firstDot);
    resize(1000, 700, { plot: { width: 900, height: 22 + 4 * 44 } });
    // The first row on screen stays on screen.
    expect(rows().map((r) => r.querySelector(".ins-rib-rank")!.textContent)).toEqual(["1", "2", "3", "4"]);
    expect(pagerText("Range pages")).toBe("1–4 of 6");
  });

  it("loops: one ring at a time, sized to the plot, with previous and next", () => {
    pane(1000, 700, { plot: { width: 900, height: 400 } });
    const onInspect = vi.fn();
    render(<Harness chart="loops" actions={loops()} onInspect={onInspect} />);
    expect(screen.getAllByTestId("ins-ring")).toHaveLength(1);
    const ring = () => screen.getByTestId("ins-ring");
    expect(ring().style.width).toBe("400px");
    expect(screen.getByText("Loop 1 of 2")).toBeTruthy();
    // Wide plot: the loop's story sits beside the ring.
    expect(within(plot()).getByRole("list")).toBeTruthy();
    const first = within(ring()).getAllByRole("button").map((b) => b.getAttribute("aria-label"));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Loop 2 of 2")).toBeTruthy();
    expect(within(ring()).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).not.toEqual(first);
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);

    // Narrow: the ring fills the smaller side and the story moves into Details.
    resize(500, 700, { plot: { width: 452, height: 300 } });
    expect(ring().style.width).toBe("300px");
    expect(within(plot()).queryByRole("list")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(within(screen.getByRole("dialog", { name: "Comparison loops details" })).getAllByRole("listitem")).toHaveLength(3);
  });
});

// ------------------------------------------------------------------ theme

describe("Insights theme", () => {
  /** A snapshot with `n` ranked books: over 300 draws the uncertainty map on a canvas. */
  function denseSnapshot(n: number): ShelfSnapshot {
    const base = makeSnapshot({ actions: chain() });
    const keys: EntityKey[] = Array.from({ length: n }, (_, i) => `b:${i + 1}`);
    const entities = new Map<EntityKey, Entity>(keys.map((key, i) => [key, { key, kind: "book", name: `Book ${i + 1}`, authors: [`Author ${i + 1}`], bookIds: [i + 1], covers: [null] }]));
    const estimates: Record<EntityKey, EntityEstimate> = Object.fromEntries(
      keys.map((key, i) => [key, { key, mean: -i, sd: 1, rank: i + 1, lo: i + 1, hi: Math.min(n, i + 1 + (i % 3 ? 2 : 80)), pTop: 0, placed: true, suggested: null, boundary: false }]),
    );
    return { ...base, entities, active: keys, projection: { ...base.projection!, order: keys, unplaced: [], estimates } };
  }

  /** The real light and dark tokens from globals.css, so the canvas reads what the browser would. */
  function installPalette() {
    const css = readFileSync("src/app/globals.css", "utf8");
    const blocks = [":root {", ':root[data-theme="dark"] {'].map((sel) => {
      const start = css.indexOf(sel);
      return css.slice(start, css.indexOf("\n}", start) + 2);
    });
    const style = document.createElement("style");
    style.textContent = blocks.join("\n");
    document.head.appendChild(style);
    return () => style.remove();
  }

  it("redraws the dense canvas in the new palette on a theme change, without a resize or remount", () => {
    const removePalette = installPalette();
    const passes: string[][] = [];
    let pass: string[] = [];
    const ctx = {
      fillStyle: "",
      globalAlpha: 1,
      setTransform() {},
      clearRect() {
        pass = [];
        passes.push(pass);
      },
      beginPath() {},
      moveTo() {},
      arc() {},
      fill() {
        pass.push(ctx.fillStyle);
      },
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    pane(1000, 700, { plot: { width: 900, height: 480 } });
    try {
      const { container } = render(
        <ThemeProvider>
          <ThemePicker />
          <Insights snap={denseSnapshot(301)} chart="uncertainty" onInspect={vi.fn()} onCompare={vi.fn()} onStart={vi.fn()} />
        </ThemeProvider>,
      );
      const canvas = container.querySelector<HTMLCanvasElement>("canvas.ins-canvas")!;
      const svg = within(plot()).getByRole("img");
      expect(canvas).toBeTruthy();
      expect(svg.getAttribute("aria-label")).toMatch(/301/);
      // Painted back to front: early, settled, close, thin.
      expect(passes.at(-1)).toEqual(["#748090", "#415064", "#244bea", "#ac4900"]);
      const size = [canvas.width, canvas.height];
      const drawn = passes.length;

      fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(passes.length).toBeGreaterThan(drawn);
      expect(passes.at(-1)).toEqual(["#92a0b4", "#b8c9e7", "#91afff", "#ffb472"]);
      expect([canvas.width, canvas.height]).toEqual(size);
      expect(container.querySelector("canvas.ins-canvas")).toBe(canvas);
      expect(within(plot()).getByRole("img")).toBe(svg);

      fireEvent.click(screen.getByRole("radio", { name: "Light" }));
      expect(passes.at(-1)).toEqual(["#748090", "#415064", "#244bea", "#ac4900"]);
    } finally {
      removePalette();
      window.localStorage.removeItem(THEME_KEY);
      delete document.documentElement.dataset.theme;
      delete document.documentElement.dataset.preference;
    }
  });
});

// ------------------------------------------------------------------ deep links through the workspace

describe("Insights deep links", () => {
  async function openShelf(url: string) {
    const { ShelfPage } = await import("@/ui/Shelf");
    const server = new FakeServer();
    for (const a of chain()) server.externalAction(a);
    vi.stubGlobal("fetch", server.fetch);
    setStoreAccount("00000000-0000-4000-8000-0000000000aa");
    nav.reset(url);
    const id = new URL(url, "http://localhost").pathname.split("/")[2];
    render(<ShelfPage id={id} />);
    await waitFor(() => expect(screen.getByRole("navigation", { name: "Charts" })).toBeTruthy());
  }
  const current = () => screen.getByRole("navigation", { name: "Charts" }).querySelector("[aria-current=page]")!.textContent;

  it("falls back to history for an unknown chart and restores charts on back and forward", async () => {
    await openShelf("/s/deep1?view=insights&chart=bogus");
    expect(current()).toBe("History");
    fireEvent.click(screen.getByRole("link", { name: "Ranges" }));
    expect(nav.push).toHaveBeenLastCalledWith("/s/deep1?view=insights&chart=ranges", { scroll: false });
    expect(current()).toBe("Ranges");
    expect(screen.getByRole("heading", { name: "Rank ranges" })).toBeTruthy();
    fireEvent.click(screen.getByRole("link", { name: "Top N" }));
    expect(current()).toBe("Top N");
    act(() => nav.back());
    expect(current()).toBe("Ranges");
    act(() => nav.back());
    expect(current()).toBe("History");
    act(() => nav.forward());
    expect(current()).toBe("Ranges");
  });

  it("opens a deep-linked chart directly and keeps old ?view=insights links on history", async () => {
    await openShelf("/s/deep2?view=insights&chart=loops");
    expect(current()).toBe("Loops");
    expect(screen.getByRole("heading", { name: "Comparison loops" })).toBeTruthy();
    cleanup();
    await openShelf("/s/deep3?view=insights");
    expect(current()).toBe("History");
    // The workspace's view shortcuts still work from Insights.
    fireEvent.keyDown(window, { key: "1" });
    expect(nav.replace).toHaveBeenLastCalledWith("/s/deep3", { scroll: false });
  });
});
