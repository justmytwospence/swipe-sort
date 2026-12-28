// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Action } from "@/domain/types";
import { rankHistory, type HistoryInput } from "@/engine/history";
import { Insights } from "@/ui/Insights";
import { RankHistory } from "@/ui/RankHistory";
import { FakeServer, installDomPolyfills, KEYS, makeSnapshot, resetViewport, setViewport } from "./ui-support";

// jsdom has no layout, so the virtualizer would render no rows: render them all.
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 64, size: 64, end: (index + 1) * 64 })),
    getTotalSize: () => count * 64,
    options: { scrollMargin: 0 },
  }),
}));

installDomPolyfills();

/** A stand-in for the history Worker that records what it was sent and answers on demand. */
class MockWorker {
  static all: MockWorker[] = [];
  static throwOnCreate = false;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  posted: HistoryInput[] = [];
  terminated = false;
  constructor(
    public url: URL | string,
    public options?: WorkerOptions,
  ) {
    if (MockWorker.throwOnCreate) throw new Error("no workers");
    MockWorker.all.push(this);
  }
  postMessage(m: HistoryInput) {
    this.posted.push(m);
  }
  terminate() {
    this.terminated = true;
  }
  reply(data: unknown) {
    act(() => this.onmessage?.({ data } as MessageEvent));
  }
  /** Answer with the real engine so the UI is checked against real reconstructed history. */
  answer() {
    this.reply({ points: rankHistory(this.posted[0]) });
  }
}

beforeEach(() => {
  MockWorker.all = [];
  MockWorker.throwOnCreate = false;
  vi.stubGlobal("Worker", MockWorker);
  vi.stubGlobal("fetch", new FakeServer().fetch);
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 400 });
});
afterEach(() => {
  cleanup();
  resetViewport();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const win = (a: string, b: string): Action => ({ t: "judge", a, b, r: "a" });
/** b:1 beats b:2, ..., b:5 beats b:6: a clean chain, so ranks grow one book at a time. */
const chain = (): Action[] => KEYS.slice(0, -1).map((k, i) => win(k, KEYS[i + 1]));

function setup(actions: Action[] = chain()) {
  const onInspect = vi.fn();
  const snap = makeSnapshot({ actions });
  const view = render(<RankHistory snap={snap} onInspect={onInspect} />);
  return { onInspect, snap, ...view };
}

const tracked = () => within(screen.getByRole("list", { name: "Tracked books at this decision" })).getAllByRole("listitem");
/** In a landscape phone the tracked titles, pin search and decision count sit in the Details sheet. */
const openDetails = () => fireEvent.click(screen.getByRole("button", { name: "Details" }));
const landscapePhone = () => setViewport({ width: 844, height: 390, coarse: true, hover: false });
const openTable = () => fireEvent.click(screen.getByRole("button", { name: "Show as table" }));

describe("RankHistory worker states", () => {
  it("sends the stable inputs to a module worker and shows loading", () => {
    const { snap } = setup();
    expect(screen.getByText("Loading rank history…")).toBeTruthy();
    expect(MockWorker.all).toHaveLength(1);
    const w = MockWorker.all[0];
    expect(w.options).toEqual({ type: "module" });
    expect(String(w.url)).toContain("history.worker");
    expect(w.posted).toHaveLength(1);
    expect(w.posted[0].members).toEqual(KEYS);
    expect(w.posted[0].events).toBe(snap.events);
    expect(w.posted[0].topN).toBe(snap.projection!.topN);
    expect(w.posted[0].seeds).toEqual([]);
  });

  it("shows an error, then retries with a new worker", () => {
    setup();
    MockWorker.all[0].reply({ error: true });
    expect(screen.getByText("Rank history couldn’t load.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByText("Loading rank history…")).toBeTruthy();
    expect(MockWorker.all).toHaveLength(2);
    expect(MockWorker.all[0].terminated).toBe(true);
    MockWorker.all[1].answer();
    expect(screen.queryByText("Rank history couldn’t load.")).toBeNull();
    expect(screen.getByLabelText("Scrub through decisions")).toBeTruthy();
  });

  it("shows the error when the worker cannot start or throws", () => {
    MockWorker.throwOnCreate = true;
    setup();
    expect(screen.getByText("Rank history couldn’t load.")).toBeTruthy();
    cleanup();
    MockWorker.throwOnCreate = false;
    setup();
    act(() => MockWorker.all[0].onerror?.(new Event("error")));
    expect(screen.getByText("Rank history couldn’t load.")).toBeTruthy();
  });

  it("asks for another decision when there are fewer than two checkpoints", () => {
    setup([win("b:1", "b:2")]);
    MockWorker.all[0].answer();
    expect(screen.getByText("Make another decision to see how ranks change.")).toBeTruthy();
    expect(screen.queryByLabelText("Scrub through decisions")).toBeNull();
  });

  it("terminates on unmount and ignores a stale worker after new inputs", () => {
    const onInspect = vi.fn();
    const first = makeSnapshot({ actions: chain().slice(0, 3) });
    const { rerender, unmount } = render(<RankHistory snap={first} onInspect={onInspect} />);
    const old = MockWorker.all[0];
    rerender(<RankHistory snap={makeSnapshot({ actions: chain() })} onInspect={onInspect} />);
    expect(old.terminated).toBe(true);
    expect(MockWorker.all).toHaveLength(2);
    // A late reply from the first worker must not be shown.
    old.reply({ points: rankHistory(old.posted[0]) });
    expect(screen.getByText("Loading rank history…")).toBeTruthy();
    const current = MockWorker.all[1];
    current.answer();
    expect(screen.getByText("5 decisions")).toBeTruthy();
    unmount();
    expect(current.terminated).toBe(true);
  });

  it("does not start a second worker on hover or selection", () => {
    setup();
    MockWorker.all[0].answer();
    fireEvent.change(screen.getByLabelText("Scrub through decisions"), { target: { value: "1" } });
    expect(MockWorker.all).toHaveLength(1);
  });
});

describe("RankHistory chart", () => {
  it("tracks the current top three on a narrow plot, starting at the latest decision", () => {
    setup();
    MockWorker.all[0].answer();
    const items = tracked();
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toContain("Book 1");
    expect(items[0].textContent).toContain("#1");
    expect(screen.getByText("Decision 5")).toBeTruthy();
    expect((screen.getByLabelText("Scrub through decisions") as HTMLInputElement).value).toBe("4");
    expect(screen.getByLabelText("Scrub through decisions").getAttribute("aria-valuetext")).toBe("Decision 5 of 5");
    expect(screen.getByText("Book 5 beat Book 6")).toBeTruthy();
  });

  it("tracks the top five in a panel beside the chart on a wide plot", () => {
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 800 });
    setup();
    MockWorker.all[0].answer();
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull();
    const side = screen.getByRole("complementary", { name: "Chart controls" });
    expect(within(side).getByText("Decision 5")).toBeTruthy();
    expect(within(side).getByLabelText("Pin a book")).toBeTruthy();
    expect(tracked()).toHaveLength(5);
  });

  it("keeps the scrubber and its readout on screen in a landscape phone, the rest in Details", () => {
    landscapePhone();
    setup();
    MockWorker.all[0].answer();
    expect(screen.queryByRole("list", { name: "Tracked books at this decision" })).toBeNull();
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(screen.getByText("Decision 5")).toBeTruthy();
    expect(screen.getByText("Book 5 beat Book 6")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Scrub through decisions"), { target: { value: "0" } });
    expect(screen.getByText("Decision 1")).toBeTruthy();
    openDetails();
    expect(within(screen.getByRole("dialog", { name: "Rank history details" })).getByRole("list", { name: "Tracked books at this decision" })).toBeTruthy();
  });

  it("scrubs with the range input and reports new and unranked books and movement", () => {
    setup();
    MockWorker.all[0].answer();
    const slider = screen.getByLabelText("Scrub through decisions");
    fireEvent.change(slider, { target: { value: "0" } });
    expect(screen.getByText("Decision 1")).toBeTruthy();
    expect(screen.getByText("Book 1 beat Book 2")).toBeTruthy();
    const book3 = () => tracked().find((li) => li.textContent?.includes("Book 3"))!;
    expect(within(book3()).getByText("Not ranked")).toBeTruthy();
    fireEvent.change(slider, { target: { value: "1" } });
    expect(screen.getByText("Decision 2")).toBeTruthy();
    expect(within(book3()).getByText("New")).toBeTruthy();
    expect(within(book3()).getByText("#3")).toBeTruthy();
    fireEvent.change(slider, { target: { value: "2" } });
    expect(within(book3()).getByText("no change")).toBeTruthy();
  });

  it("snaps to the nearest checkpoint on pointer hover", () => {
    const { container } = setup();
    MockWorker.all[0].answer();
    const svg = container.querySelector(".rh-chart svg")!;
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 280, width: 400, height: 280, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.pointerMove(svg, { clientX: 0 });
    expect(screen.getByText("Decision 1")).toBeTruthy();
    fireEvent.pointerMove(svg, { clientX: 400 });
    expect(screen.getByText("Decision 5")).toBeTruthy();
    expect((screen.getByLabelText("Scrub through decisions") as HTMLInputElement).value).toBe("4");
  });

  it("pins a searched book with a thicker cobalt line and a marker, and unpins it", () => {
    const { container } = setup();
    MockWorker.all[0].answer();
    expect(tracked().some((li) => li.textContent?.includes("Book 5"))).toBe(false);
    fireEvent.change(screen.getByLabelText("Pin a book"), { target: { value: "book 5" } });
    fireEvent.click(within(screen.getByRole("list", { name: "Matching books" })).getByRole("button", { name: "Book 5" }));
    const items = tracked();
    expect(items).toHaveLength(4);
    expect(items[3].textContent).toContain("Book 5");
    expect(items[3].textContent).toContain("#5");
    expect(screen.getByText(/Pinned:/)).toBeTruthy();
    const pin = container.querySelector<SVGGElement>(".rh-line.pin")!;
    // The pinned line takes the theme's accent (a token, so dark mode has its own value).
    expect(pin.style.getPropertyValue("--c")).toBe("var(--chart-pin)");
    expect(Number(pin.querySelector("polyline")!.getAttribute("stroke-width"))).toBeGreaterThan(2.5);
    expect(pin.querySelectorAll("rect").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Unpin Book 5" }));
    expect(tracked()).toHaveLength(3);
    expect(container.querySelector(".rh-line.pin")).toBeNull();
  });

  it("explains an empty search", () => {
    setup();
    MockWorker.all[0].answer();
    fireEvent.change(screen.getByLabelText("Pin a book"), { target: { value: "zzz" } });
    expect(screen.getByText("No ranked book matches.")).toBeTruthy();
  });

  it("lists displayed ranks in a table dialog with contained scrolling", () => {
    setup();
    MockWorker.all[0].answer();
    expect(screen.queryByRole("table")).toBeNull();
    openTable();
    const dialog = screen.getByRole("dialog", { name: "Rank history table" });
    const region = within(dialog).getByRole("region", { name: "Rank history table" });
    expect(region.getAttribute("tabindex")).toBe("0");
    const table = within(region).getByRole("table");
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(1 + 5);
    expect(within(rows[0]).getAllByRole("columnheader").map((c) => c.textContent)).toEqual(["Decision", "Book 1", "Book 2", "Book 3"]);
    // decision 1: only books 1 and 2 are ranked
    expect(within(rows[1]).getAllByRole("cell").map((c) => c.textContent)).toEqual(["1", "2", "–Not ranked"]);
    expect(within(rows[5]).getAllByRole("cell").map((c) => c.textContent)).toEqual(["1", "2", "3"]);
  });

  it("labels a sampled history as 32 of N decisions", () => {
    const members = KEYS;
    const actions: Action[] = Array.from({ length: 40 }, (_, i) => win(members[i % 6], members[(i + 1) % 6]));
    setup(actions);
    MockWorker.all[0].answer();
    expect(screen.getByText(/32 of 40 decisions/)).toBeTruthy();
    expect(screen.getByText(/Movement spans sampled intervals/)).toBeTruthy();
    openTable();
    expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(1 + 32);
    expect(screen.getByLabelText("Scrub through decisions").getAttribute("aria-valuetext")).toBe("Decision 40 of 40");
  });

  it("opens the existing inspector from a title and closes the Details sheet", () => {
    landscapePhone();
    const { onInspect } = setup();
    MockWorker.all[0].answer();
    openDetails();
    fireEvent.click(screen.getByRole("button", { name: "Book 2" }));
    expect(onInspect).toHaveBeenCalledWith("b:2");
    expect(screen.queryByRole("dialog", { name: "Rank history details" })).toBeNull();
  });

  it("uses the live projection order at the final checkpoint", () => {
    const snap = makeSnapshot({ actions: chain() });
    const onInspect = vi.fn();
    const live = { ...snap, projection: { ...snap.projection!, order: ["b:3", "b:1", "b:2", ...snap.projection!.order.slice(3)] } };
    render(<RankHistory snap={live} onInspect={onInspect} />);
    MockWorker.all[0].answer();
    const items = tracked();
    expect(items.map((li) => li.querySelector(".rh-title")!.textContent)).toEqual(["Book 3", "Book 1", "Book 2"]);
    expect(items[0].textContent).toContain("#1");
  });
});

describe("Insights shell", () => {
  const props = () => ({ onInspect: vi.fn(), onCompare: vi.fn(), onStart: vi.fn() });

  it("mounts only the active chart and keeps the methodology link in About this chart", () => {
    render(<Insights snap={makeSnapshot({ actions: chain() })} {...props()} />);
    expect(screen.getByRole("heading", { name: "Rank history" })).toBeTruthy();
    expect(screen.getAllByRole("region")).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "Rank uncertainty" })).toBeNull();
    expect(MockWorker.all).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "About this chart" }));
    const about = screen.getByRole("dialog", { name: "About this chart" });
    expect(within(about).getByText("Reconstructed from your decisions using today’s books and starting scores.")).toBeTruthy();
    expect(within(about).getByRole("list", { name: "Evidence so far" }).textContent).toContain("5 comparisons");
    expect(within(about).getByRole("link", { name: "How rankings work" }).getAttribute("href")).toBe("/methodology");
  });

  it("switches charts in place and terminates the history worker", () => {
    render(<Insights snap={makeSnapshot({ actions: chain() })} {...props()} />);
    const worker = MockWorker.all[0];
    // 400px pane: a labelled select with previous and next.
    fireEvent.change(screen.getByRole("combobox", { name: "Chart" }), { target: { value: "uncertainty" } });
    expect(worker.terminated).toBe(true);
    expect(screen.getByRole("heading", { name: "Rank uncertainty" })).toBeTruthy();
    expect(screen.queryByLabelText("Scrub through decisions")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next chart" }));
    expect(screen.getByRole("heading", { name: "Top 3 chances" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Previous chart" }));
    fireEvent.click(screen.getByRole("button", { name: "Previous chart" }));
    expect(screen.getByRole("heading", { name: "Rank history" })).toBeTruthy();
    expect(MockWorker.all).toHaveLength(2);
  });

  it("opens the uncertainty table in a dialog", () => {
    render(<Insights snap={makeSnapshot({ actions: chain() })} chart="uncertainty" {...props()} />);
    expect(screen.queryByRole("table")).toBeNull();
    openTable();
    const dialog = screen.getByRole("dialog", { name: "Rank uncertainty table" });
    expect(within(dialog).getAllByRole("row")).toHaveLength(1 + 6);
    fireEvent.click(within(dialog).getByRole("button", { name: "Book 4" }));
    expect(screen.queryByRole("dialog", { name: "Rank uncertainty table" })).toBeNull();
  });

  it("shows one empty state with help still available", () => {
    const p = props();
    render(<Insights snap={makeSnapshot()} chart="loops" {...p} />);
    expect(screen.getAllByText("Compare books to see rank estimates.")).toHaveLength(1);
    expect(screen.queryByText(/No loops yet/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect(p.onStart).toHaveBeenCalledWith("continue");
    fireEvent.click(screen.getByRole("button", { name: "About this chart" }));
    expect(screen.getByRole("link", { name: "How rankings work" }).getAttribute("href")).toBe("/methodology");
    expect(MockWorker.all).toHaveLength(0);
  });
});
