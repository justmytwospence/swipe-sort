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
import { FakeServer, installDomPolyfills, KEYS, makeSnapshot, PHONE, resetViewport, setViewport } from "./ui-support";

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
  resetViewport();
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
const controls = () => screen.getByRole("complementary", { name: "Chart controls" });
const landscapePhone = () => setViewport({ width: 844, height: 390, coarse: true, hover: false });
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
  it("history: the graph takes the measured plot; its panel moves into Details in a landscape phone", () => {
    pane(1000, 700, { plot: { width: 640, height: 420 } });
    const { container } = render(<Harness />);
    MockWorker.all[0].answer();
    const svg = container.querySelector(".rh-chart svg")!;
    expect(svgSize(svg)).toEqual([640, 420]);
    expect(controls()).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull();

    // The inspector opens: the pane narrows and the chart redraws to fit.
    resize(600, 500, { plot: { width: 552, height: 260 } });
    expect(svgSize(container.querySelector(".rh-chart svg")!)).toEqual([552, 260]);
    landscapePhone();
    expect(screen.queryByRole("complementary", { name: "Chart controls" })).toBeNull();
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
    landscapePhone();
    resize(1000, 380, { plot: { width: 900, height: 200 } });
    expect(svgSize(svg())).toEqual([900, 200]);
    // A landscape phone: the legend moves into Details.
    expect(container.querySelector(".ins-legend")).toBeNull();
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
    // The loop's story sits with the controls, not over the ring.
    expect(within(controls()).getAllByRole("listitem")).toHaveLength(3);
    const first = within(ring()).getAllByRole("button").map((b) => b.getAttribute("aria-label"));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Loop 2 of 2")).toBeTruthy();
    expect(within(ring()).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).not.toEqual(first);
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);

    // The ring fills the smaller side; in a landscape phone the story moves into Details.
    landscapePhone();
    resize(500, 700, { plot: { width: 452, height: 300 } });
    expect(ring().style.width).toBe("300px");
    expect(screen.queryByRole("list")).toBeNull();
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

// ------------------------------------------------------------------ the chart frame

const press = (key: string, o: KeyboardEventInit = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key, ...o });
const button = (name: string) => screen.getByRole("button", { name });
const focusDialog = (name: string) => screen.queryByRole("dialog", { name });
const TITLES: Record<ChartId, string> = { history: "Rank history", uncertainty: "Rank uncertainty", top: "Top 3 chances", loops: "Comparison loops", ranges: "Rank ranges" };

describe("Focus mode", () => {
  it.each(CHART_IDS)("%s: fills the window as a modal dialog and gives focus back on Escape and Close", (chart) => {
    const { container } = render(<Harness chart={chart} actions={loops()} />);
    if (chart === "history") MockWorker.all[0].answer();
    const stage = container.querySelector(".ins-stage")!;
    const enter = button("Focus chart");
    // In the chart, not in the header the iOS app hides.
    expect(stage.contains(enter)).toBe(true);
    enter.focus();

    fireEvent.click(enter);
    const dialog = focusDialog(TITLES[chart])!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.classList.contains("scrim")).toBe(true);
    expect(dialog.parentElement!.parentElement).toBe(document.body);
    expect(document.body.style.overflow).toBe("hidden");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Close" }));

    press("Escape");
    expect(focusDialog(TITLES[chart])).toBeNull();
    expect(stage.contains(button("Focus chart"))).toBe(true);
    expect(document.activeElement).toBe(button("Focus chart"));
    expect(document.body.style.overflow).toBe("");

    fireEvent.click(button("Focus chart"));
    fireEvent.click(button("Close"));
    expect(focusDialog(TITLES[chart])).toBeNull();
    expect(document.activeElement).toBe(button("Focus chart"));
  });

  it("keeps the chart's state, re-measures it on resize and keeps Tab inside", () => {
    pane(1000, 700, { plot: { width: 900, height: 44 + 3 * 44 } });
    render(<Harness chart="top" />);
    fireEvent.click(within(screen.getByRole("navigation", { name: "Top N pages" })).getByRole("button", { name: "Next" }));
    fireEvent.click(button("Focus chart"));
    const dialog = focusDialog("Top 3 chances")!;
    expect(pagerText("Top N pages")).toBe("4–6 of 6");
    resize(1000, 900, { plot: { width: 900, height: 600 } });
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(6);

    const all = [...dialog.querySelectorAll<HTMLElement>("button:not([disabled]), input")];
    all.at(-1)!.focus();
    press("Tab");
    expect(document.activeElement).toBe(all[0]);
    press("Tab", { shiftKey: true });
    expect(document.activeElement).toBe(all.at(-1));
  });

  it("lets a dialog opened from it take Escape first", () => {
    render(<Harness chart="uncertainty" />);
    fireEvent.click(button("Focus chart"));
    button("Show as table").focus();
    fireEvent.click(button("Show as table"));
    expect(focusDialog("Rank uncertainty table")).toBeTruthy();
    press("Escape");
    expect(focusDialog("Rank uncertainty table")).toBeNull();
    expect(focusDialog("Rank uncertainty")).toBeTruthy();
    expect(document.activeElement).toBe(button("Show as table"));
    expect(document.body.style.overflow).toBe("hidden");
    press("Escape");
    expect(focusDialog("Rank uncertainty")).toBeNull();
    expect(document.body.style.overflow).toBe("");
  });

  it("leaves nothing behind when the chart goes away", () => {
    const view = render(<Harness chart="ranges" />);
    fireEvent.click(button("Focus chart"));
    view.unmount();
    expect(document.body.querySelector(".cf, .cf-host")).toBeNull();
    expect(document.body.style.overflow).toBe("");
  });

  it("steps aside for the inspector column on large, and stays under its sheet below that", () => {
    const onInspect = vi.fn();
    render(<Harness chart="ranges" onInspect={onInspect} />);
    const inspect = () => fireEvent.click(plot().querySelector("button.ins-rib-row")!);
    fireEvent.click(button("Focus chart"));
    inspect();
    expect(focusDialog("Rank ranges")).toBeNull();
    setViewport({ width: 1000 });
    fireEvent.click(button("Focus chart"));
    inspect();
    expect(focusDialog("Rank ranges")).toBeTruthy();
    expect(onInspect).toHaveBeenCalledTimes(2);
  });
});

describe("Tooltip and Escape", () => {
  it("dismisses the pinned scatter card before leaving focus mode", () => {
    pane(1000, 700, { plot: { width: 900, height: 480 } });
    render(<Harness chart="uncertainty" />);
    setViewport(PHONE);
    fireEvent.click(button("Focus chart"));
    const svg = within(plot()).getByRole("img");
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, right: 900, bottom: 480, width: 900, height: 480, x: 0, y: 0, toJSON: () => ({}) });
    const dot = svg.querySelector("circle.ins-dot")!;
    const tap = new MouseEvent("pointerdown", { bubbles: true, clientX: Number(dot.getAttribute("cx")), clientY: Number(dot.getAttribute("cy")) });
    Object.defineProperty(tap, "pointerType", { value: "touch" });
    fireEvent(screen.getByTestId("ins-hit"), tap);
    const card = () => screen.queryByRole("group", { name: /details$/ });
    expect(card()).toBeTruthy();
    press("Escape");
    expect(card()).toBeNull();
    expect(focusDialog("Rank uncertainty")).toBeTruthy();
    press("Escape");
    expect(focusDialog("Rank uncertainty")).toBeNull();
  });
});

describe("Show as table", () => {
  const open = (name: string) => {
    fireEvent.click(button("Show as table"));
    return within(screen.getByRole("dialog", { name: `${name} table` })).getByRole("table");
  };
  const heads = (table: HTMLElement) => within(table).getAllByRole("columnheader").map((c) => c.textContent);
  const cells = (row: HTMLElement) => [...row.children].map((c) => c.textContent);
  const scoped = (table: HTMLElement) => {
    expect([...table.querySelectorAll("thead th")].every((th) => th.getAttribute("scope") === "col")).toBe(true);
    expect([...table.querySelectorAll("tbody tr")].every((tr) => tr.firstElementChild!.matches('th[scope="row"]'))).toBe(true);
  };

  it("top N: lists every book with the chance its bar draws", () => {
    pane(1000, 700, { plot: { width: 900, height: 44 + 3 * 44 } });
    const onInspect = vi.fn();
    render(<Harness chart="top" onInspect={onInspect} />);
    const shown = within(plot()).getAllByRole("listitem")[0].querySelector(".ins-race-p")!.textContent!.replace("Compare", "");
    const table = open("Top 3 chances");
    expect(table.querySelector("caption")!.textContent).toBe("Each book’s chance of finishing in your top 3");
    expect(heads(table)).toEqual(["Title", "Rank", "Chance", "Standing"]);
    scoped(table);
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(1 + 6);
    expect(cells(rows[1]).slice(0, 3)).toEqual(["Book 1", "1", shown]);
    fireEvent.click(within(table).getByRole("button", { name: "Book 4" }));
    expect(onInspect).toHaveBeenCalledWith("b:4");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("ranges: ranks and 90% ranges, matching the rows", () => {
    render(<Harness chart="ranges" />);
    const range = plot().querySelector(".ins-rib-range")!.textContent;
    const table = open("Rank ranges");
    expect(table.querySelector("caption")).toBeTruthy();
    expect(heads(table)).toEqual(["Title", "Rank", "90% range", "Your tier"]);
    scoped(table);
    expect(cells(within(table).getAllByRole("row")[1])).toEqual(["Book 1", "1", range, "no tier"]);
  });

  it("loops: every link of every loop", () => {
    render(<Harness chart="loops" actions={loops()} />);
    const table = open("Comparison loops");
    expect(table.querySelector("caption")).toBeTruthy();
    expect(heads(table)).toEqual(["Winner", "Loser", "Score", "Loop"]);
    scoped(table);
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(6);
    expect(rows.map((r) => cells(r)[3])).toEqual(["1", "1", "1", "2", "2", "2"]);
    expect(cells(rows[0])[2]).toBe("1–0");
  });
});

describe("Controls placement", () => {
  const frame = () => document.querySelector(".cf")!.getAttribute("data-layout");

  it("puts them beside the chart from expanded and under it below", () => {
    setViewport({ width: 840 });
    render(<Harness chart="ranges" />);
    expect(frame()).toBe("side");
    expect(within(controls()).getByRole("searchbox", { name: "Find a book" })).toBeTruthy();
    setViewport({ width: 839 });
    expect(frame()).toBe("under");
    expect(within(controls()).getByRole("searchbox", { name: "Find a book" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull();
  });

  it("gives a landscape phone's room to the chart, with icon actions and the controls in a sheet", () => {
    render(<Harness chart="top" />);
    landscapePhone();
    expect(frame()).toBe("low");
    expect(screen.queryByRole("complementary", { name: "Chart controls" })).toBeNull();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByText(/all but certain/)).toBeNull();
    for (const name of ["Details", "Show as table", "Focus chart", "About this chart"]) {
      expect(button(name).textContent).toBe("");
    }
    fireEvent.click(button("Details"));
    const sheet = screen.getByRole("dialog", { name: "Top 3 chances details" });
    expect(within(sheet).getByRole("searchbox", { name: "Find a book" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "Settle my top 3" })).toBeTruthy();
    // Turned upright, the sheet closes and the controls are back on the page.
    setViewport({ width: 390, height: 844 });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(controls()).getByRole("searchbox")).toBeTruthy();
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
