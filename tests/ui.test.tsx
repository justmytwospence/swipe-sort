// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Action, EntityKey } from "@/domain/types";
import { reloadLibrary } from "@/client/library";
import { resetStoreAccount, setStoreAccount } from "@/client/store";
import { Inspector } from "@/ui/Inspector";
import { Landing } from "@/ui/Landing";
import { Play, type PlayProps } from "@/ui/Play";
import { Ranking } from "@/ui/Ranking";
import { ShelfPage } from "@/ui/Shelf";
import { QuickTier } from "@/ui/Tiers";
import { FakeServer, installDomPolyfills, makeSnapshot } from "./ui-support";

const workspaceNav = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => workspaceNav,
  useSearchParams: () => new URLSearchParams({ view: "tiers" }),
  usePathname: () => "/s/shelf",
}));

// jsdom has no layout, so the virtualizer would render no rows: render them all.
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 64, size: 64, end: (index + 1) * 64 })),
    getTotalSize: () => count * 64,
    options: { scrollMargin: 0 },
  }),
}));

installDomPolyfills();

beforeEach(() => {
  vi.stubGlobal("fetch", new FakeServer().fetch);
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 400 });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ------------------------------------------------------------------ Play

function setupPlay(over: Partial<PlayProps> = {}, snapOpts: Parameters<typeof makeSnapshot>[0] = {}) {
  const props = {
    snap: makeSnapshot(snapOpts),
    shelfName: "Test",
    question: "Which book did you like more?",
    onExit: vi.fn(),
    onChoose: vi.fn(),
    onSkip: vi.fn(),
    onSkipSide: vi.fn(),
    onExclude: vi.fn(),
    onTier: vi.fn(),
    onUndo: vi.fn(),
    onEdit: vi.fn(),
    onRestoreView: vi.fn(),
    onPalette: vi.fn(),
    onHelp: vi.fn(),
    ...over,
  } satisfies PlayProps;
  const view = render(<Play {...props} />);
  return { props, ...view };
}

describe("Suggested tiers workspace shortcuts", () => {
  it("reserves C while Suggested is open, even with an empty review", async () => {
    const server = new FakeServer();
    const fetch = vi.fn(server.fetch);
    vi.stubGlobal("fetch", fetch);
    workspaceNav.replace.mockClear();
    setStoreAccount("suggested-shortcuts-test");
    const workspace = render(<ShelfPage id="suggested-shortcuts" />);
    fireEvent.click(await screen.findByRole("button", { name: "Suggested" }));
    fireEvent.keyDown(document.body, { key: "c" });
    expect(fetch.mock.calls.some(([input]) => String(input).endsWith("/round"))).toBe(false);
    expect(workspaceNav.replace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "My tiers" }));
    fireEvent.keyDown(document.body, { key: "c" });
    await waitFor(() => expect(workspaceNav.replace).toHaveBeenCalledWith("/s/suggested-shortcuts?view=play", { scroll: false }));
    workspace.unmount();
    resetStoreAccount();
  });
});

describe("Play keyboard", () => {
  const key = (k: string, init: KeyboardEventInit = {}, target: Element | Window = document.body) => fireEvent.keyDown(target, { key: k, ...init });

  it("maps arrows, =, space, shift+arrow, z and Escape", () => {
    const { props } = setupPlay();
    key("ArrowLeft");
    expect(props.onChoose).toHaveBeenLastCalledWith("a");
    cleanup();

    const r = setupPlay();
    key("ArrowRight");
    expect(r.props.onChoose).toHaveBeenLastCalledWith("b");
    cleanup();

    const t = setupPlay();
    key("=");
    expect(t.props.onChoose).toHaveBeenLastCalledWith("tie");
    cleanup();

    const s = setupPlay();
    key(" ");
    expect(s.props.onSkip).toHaveBeenCalledTimes(1);
    expect(s.props.onChoose).not.toHaveBeenCalled();
    cleanup();

    const ss = setupPlay();
    key("ArrowLeft", { shiftKey: true });
    expect(ss.props.onSkipSide).toHaveBeenCalledWith("b:1", "b:2");
    expect(ss.props.onChoose).not.toHaveBeenCalled();
    cleanup();

    const sr = setupPlay();
    key("ArrowRight", { shiftKey: true });
    expect(sr.props.onSkipSide).toHaveBeenCalledWith("b:2", "b:1");
    cleanup();

    const u = setupPlay();
    key("z");
    expect(u.props.onUndo).toHaveBeenCalledTimes(1);
    cleanup();

    const e = setupPlay();
    key("Escape");
    expect(e.props.onExit).toHaveBeenCalledTimes(1);
  });

  it("ignores keys typed in an input and auto-repeat", () => {
    const { props } = setupPlay();
    const input = document.createElement("input");
    document.body.append(input);
    key("ArrowLeft", {}, input);
    key("z", {}, input);
    key(" ", {}, input);
    key("ArrowRight", { repeat: true });
    key("ArrowLeft", { repeat: true });
    key(" ", { repeat: true });
    expect(props.onChoose).not.toHaveBeenCalled();
    expect(props.onSkip).not.toHaveBeenCalled();
    expect(props.onUndo).not.toHaveBeenCalled();
    input.remove();
  });

  it("does not choose twice for two quick key presses of the same prompt", () => {
    const { props } = setupPlay();
    key("ArrowLeft");
    key("ArrowRight");
    expect(props.onChoose).toHaveBeenCalledTimes(1);
  });
});

describe("Play swipe", () => {
  const surface = (c: HTMLElement) => c.querySelector<HTMLElement>(".play-surface")!;
  const down = (el: Element, x = 200, y = 100, pointerId = 1) => fireEvent.pointerDown(el, { pointerId, clientX: x, clientY: y, button: 0 });
  const move = (x: number, y = 100, pointerId = 1) => fireEvent.pointerMove(window, { pointerId, clientX: x, clientY: y });
  const up = (x: number, y = 100, pointerId = 1) => fireEvent.pointerUp(window, { pointerId, clientX: x, clientY: y });

  it("commits exactly once past 22% of the width (rightward picks b)", () => {
    const { props, container } = setupPlay();
    down(surface(container));
    move(250);
    move(320); // dx 120 > 0.22 * 400
    up(320);
    expect(props.onChoose).toHaveBeenCalledTimes(1);
    expect(props.onChoose).toHaveBeenCalledWith("b");
  });

  it("commits leftward as a", () => {
    const { props, container } = setupPlay();
    down(surface(container));
    move(100);
    move(60);
    up(60);
    expect(props.onChoose).toHaveBeenCalledTimes(1);
    expect(props.onChoose).toHaveBeenCalledWith("a");
  });

  it("does not commit below the threshold", () => {
    const { props, container } = setupPlay();
    down(surface(container));
    move(230);
    move(270); // dx 70 < 88
    up(270);
    expect(props.onChoose).not.toHaveBeenCalled();
  });

  it("cancels on vertical intent", () => {
    const { props, container } = setupPlay();
    down(surface(container));
    move(205, 160);
    move(360, 160);
    up(360, 160);
    expect(props.onChoose).not.toHaveBeenCalled();
  });

  it("cancels on pointercancel", () => {
    const { props, container } = setupPlay();
    down(surface(container));
    move(250);
    move(330);
    fireEvent.pointerCancel(window, { pointerId: 1 });
    up(330);
    expect(props.onChoose).not.toHaveBeenCalled();
  });

  it("ignores a second pointer", () => {
    const { props, container } = setupPlay();
    down(surface(container));
    down(surface(container), 220, 100, 2);
    move(330);
    up(330);
    expect(props.onChoose).not.toHaveBeenCalled();
  });

  it("does not vote again from the click that follows a swipe", () => {
    const { props, container } = setupPlay();
    down(surface(container));
    move(250);
    move(330);
    up(330);
    expect(props.onChoose).toHaveBeenCalledTimes(1);
    fireEvent.click(container.querySelector(".cand.b .cand-pick")!);
    fireEvent.click(container.querySelector(".cand.a .cand-pick")!);
    expect(props.onChoose).toHaveBeenCalledTimes(1);
  });

  it("survives the parent re-rendering mid-gesture (e.g. a save finishing)", () => {
    const { props, container, rerender } = setupPlay();
    down(surface(container));
    move(250);
    rerender(<Play {...props} snap={{ ...props.snap, status: "saving" }} onExit={() => props.onExit()} />);
    move(330);
    rerender(<Play {...props} snap={{ ...props.snap, status: "saved" }} onExit={() => props.onExit()} />);
    up(330);
    expect(props.onChoose).toHaveBeenCalledTimes(1);
    expect(props.onChoose).toHaveBeenCalledWith("b");
  });

  it("a plain click picks that side", () => {
    const { props, container } = setupPlay();
    fireEvent.click(container.querySelector(".cand.a .cand-pick")!);
    expect(props.onChoose).toHaveBeenCalledWith("a");
  });
});

describe("Play content", () => {
  it("shows no rank, tier or rating while choosing, even with plenty of evidence", () => {
    const actions: Action[] = [
      { t: "judge", a: "b:3", b: "b:4", r: "a" },
      { t: "judge", a: "b:3", b: "b:5", r: "a" },
      { t: "tier", keys: ["b:1"], tier: "S", before: null },
      { t: "tier", keys: ["b:2"], tier: "F", before: null },
    ];
    const { container } = setupPlay({}, { actions });
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/#\s?\d/);
    expect(text).not.toMatch(/\b(star|stars|rating|ratings|rank|ranked)\b/i);
    expect(text).not.toMatch(/★|☆/);
    expect(container.querySelector(".tier-chip, [class*='tier'], [class*='rank'], [class*='star']")).toBeNull();
    for (const letter of ["S", "A", "B", "C", "D", "F"]) expect(screen.queryByText(new RegExp(`^${letter}$`))).toBeNull();
    expect(screen.getByRole("button", { name: /Book 1 by Author 1/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Book 2 by Author 2/ })).toBeTruthy();
  });

  it("counts what was done this session, with no end", () => {
    setupPlay({}, { round: { count: 14, choices: 12, skips: 2 } });
    expect(screen.getByText("14 done")).toBeTruthy();
    expect(screen.queryByText(/of 10/)).toBeNull();
  });
});

describe("Play controls", () => {
  it("activates a side from its caption and from the Tie and Skip buttons", () => {
    const { props, container } = setupPlay();
    fireEvent.click(container.querySelector(".cand.b .cand-title")!);
    expect(props.onChoose).toHaveBeenCalledWith("b");
    cleanup();
    const t = setupPlay();
    fireEvent.click(screen.getByRole("button", { name: /^Tie/ }));
    expect(t.props.onChoose).toHaveBeenCalledWith("tie");
    cleanup();
    const s = setupPlay();
    fireEvent.click(screen.getByRole("button", { name: /^Skip/ }));
    expect(s.props.onSkip).toHaveBeenCalledTimes(1);
    expect(s.props.onChoose).not.toHaveBeenCalled();
  });

  it("menu actions do not vote", () => {
    const { props } = setupPlay();
    fireEvent.click(screen.getByRole("button", { name: "More for Book 1" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Skip this book for this session/ }));
    expect(props.onSkipSide).toHaveBeenCalledWith("b:1", "b:2");
    fireEvent.click(screen.getByRole("button", { name: "More for Book 2" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Exclude from this pile/ }));
    expect(props.onExclude).toHaveBeenCalledWith("b:2");
    expect(props.onChoose).not.toHaveBeenCalled();
  });

  it("a long press on a card opens that item's actions without voting, and a tier from there keeps the matchup", () => {
    vi.useFakeTimers();
    try {
      const { props, container } = setupPlay();
      const card = container.querySelector<HTMLElement>(".cand.b .cand-pick")!;
      fireEvent.pointerDown(card, { pointerId: 1, pointerType: "touch", clientX: 300, clientY: 100, button: 0 });
      act(() => void vi.advanceTimersByTime(520));
      fireEvent.pointerUp(card, { pointerId: 1, pointerType: "touch" });
      fireEvent.click(card);
      expect(props.onChoose).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("menuitem", { name: /Set tier/ }));
      expect(screen.getByRole("heading", { name: "Book 2" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "A" }));
      expect(props.onTier).toHaveBeenCalledWith("b:2", "A");
      expect(props.onChoose).not.toHaveBeenCalled();
      expect(props.onSkip).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a card's Details shows just that item", () => {
    setupPlay();
    fireEvent.click(screen.getByRole("button", { name: "More for Book 2" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Details/ }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Book 2");
    expect(dialog.textContent).not.toContain("Book 1");
  });

  it("puts the close button on the dominant hand's side", () => {
    const { container } = setupPlay();
    expect(container.querySelector(".play-top")?.getAttribute("data-hand")).toBe("right");
  });

  it("Escape closes a menu and returns focus to its button without leaving Play", () => {
    const { props } = setupPlay();
    const trigger = screen.getByRole("button", { name: "More for Book 1" });
    fireEvent.click(trigger);
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(props.onExit).not.toHaveBeenCalled();
  });

  it("disables Undo when there is nothing to undo", () => {
    setupPlay();
    expect((screen.getByRole("button", { name: "Undo (Z)" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

// ------------------------------------------------------------------ QuickTier

describe("QuickTier", () => {
  const quick = (quickIndex: number) => makeSnapshot({ round: { goal: "quick", prompt: null, quick: ["b:1", "b:2", "b:3"], quickIndex } });
  const setup = (quickIndex = 0) => {
    const p = { onTier: vi.fn(), onSkip: vi.fn(), onUndo: vi.fn(), onDone: vi.fn() };
    render(<QuickTier snap={quick(quickIndex)} {...p} />);
    return p;
  };

  it("tiers the current book from the keyboard and skips with space", () => {
    const p = setup(1);
    expect(screen.getByText("Book 2", { selector: "h1" })).toBeTruthy();
    fireEvent.keyDown(document.body, { key: "a" });
    expect(p.onTier).toHaveBeenCalledWith("b:2", "A");
    fireEvent.keyDown(document.body, { key: " " });
    expect(p.onSkip).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(p.onDone).toHaveBeenCalledTimes(1);
  });

  it("shows progress", () => {
    setup(0);
    expect(screen.getByText("1 of 3")).toBeTruthy();
    cleanup();
    setup(2);
    expect(screen.getByText("3 of 3")).toBeTruthy();
  });

  it("preloads the next three covers", () => {
    const made: { src: string }[] = [];
    vi.stubGlobal(
      "Image",
      class {
        src = "";
        referrerPolicy = "";
        decoding = "";
        constructor() {
          made.push(this);
        }
      },
    );
    try {
      const snap = makeSnapshot({ round: { goal: "quick", prompt: null, quick: ["b:1", "b:2", "b:3", "b:4", "b:5"], quickIndex: 0 } });
      for (const [i, k] of ["b:1", "b:2", "b:3", "b:4", "b:5"].entries()) snap.entities.set(k, { ...snap.entities.get(k)!, covers: [{ url: `/art/preload-${i + 1}.jpg`, color: null, width: null, height: null }] });
      render(<QuickTier snap={snap} onTier={vi.fn()} onSkip={vi.fn()} onUndo={vi.fn()} onDone={vi.fn()} />);
      expect(made.map((i) => i.src)).toEqual(["/art/preload-2.jpg", "/art/preload-3.jpg", "/art/preload-4.jpg"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows the completion state once the cursor is past the end", () => {
    const p = setup(3);
    expect(screen.getByText("Quick tier complete")).toBeTruthy();
    fireEvent.keyDown(document.body, { key: "a" });
    expect(p.onTier).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "See the board" }));
    expect(p.onDone).toHaveBeenCalled();
  });
});

// ------------------------------------------------------------------ Ranking

describe("Ranking", () => {
  const actions: Action[] = [
    { t: "judge", a: "b:4", b: "b:1", r: "a" },
    { t: "judge", a: "b:4", b: "b:2", r: "a" },
    { t: "judge", a: "b:2", b: "b:1", r: "a" },
    { t: "judge", a: "b:1", b: "b:3", r: "a" },
  ];

  function setup(snapActions: Action[] = actions) {
    const snap = makeSnapshot({ actions: snapActions });
    const spies = { onInspect: vi.fn(), onPlace: vi.fn(), onTier: vi.fn(), onExclude: vi.fn(), onRankUnplaced: vi.fn() };
    const seen: { selected: EntityKey[] } = { selected: [] };
    function Harness() {
      const [selected, setSelected] = useState<EntityKey[]>([]);
      seen.selected = selected;
      return <Ranking snap={snap} selected={selected} setSelected={setSelected} {...spies} />;
    }
    const view = render(<Harness />);
    return { snap, ...spies, seen, ...view };
  }

  it("renders a row for each ranked entry, in projection order", () => {
    const { snap, container } = setup();
    const order = snap.projection!.order;
    expect(order.length).toBeGreaterThanOrEqual(4);
    const names = [...container.querySelectorAll(".rank-row .row-text b")].map((n) => n.textContent);
    expect(names).toEqual(order.map((k) => snap.entities.get(k)!.name));
    const ranks = [...container.querySelectorAll(".rank-row .row-rank")].map((n) => n.textContent);
    expect(ranks).toEqual(order.map((_, i) => String(i + 1)));
    expect(names[0]).toBe("Book 4");
  });

  it("selecting two rows shows the selection bar; Top places them at 1", () => {
    const { snap, onPlace, seen } = setup();
    expect(screen.queryByRole("toolbar", { name: "Selected books" })).toBeNull();
    const [k0, k1] = snap.projection!.order.slice(1, 3);
    fireEvent.click(screen.getByRole("checkbox", { name: `Select ${snap.entities.get(k0)!.name}` }));
    fireEvent.click(screen.getByRole("checkbox", { name: `Select ${snap.entities.get(k1)!.name}` }));
    const bar = screen.getByRole("toolbar", { name: "Selected books" });
    expect(within(bar).getByText("2 selected")).toBeTruthy();
    fireEvent.click(within(bar).getByRole("button", { name: "Top" }));
    expect(onPlace).toHaveBeenCalledWith([k0, k1], 1);
    expect(seen.selected).toEqual([k0, k1]);
  });

  it("'Move to…' places the selection at the typed position (the drag alternative)", () => {
    const { snap, onPlace } = setup();
    const [k0, k1] = snap.projection!.order.slice(0, 2);
    fireEvent.click(screen.getByRole("checkbox", { name: `Select ${snap.entities.get(k0)!.name}` }));
    fireEvent.click(screen.getByRole("checkbox", { name: `Select ${snap.entities.get(k1)!.name}` }));
    fireEvent.click(screen.getByRole("button", { name: "Move to…" }));
    const dialog = screen.getByRole("dialog", { name: "Move to position" });
    fireEvent.change(within(dialog).getByRole("spinbutton"), { target: { value: "3" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Move" }));
    expect(onPlace).toHaveBeenCalledTimes(1);
    expect(onPlace).toHaveBeenCalledWith([k0, k1], 3);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("'Bottom' places after the last ranked entry", () => {
    const { snap, onPlace } = setup();
    const k = snap.projection!.order[0];
    fireEvent.click(screen.getByRole("checkbox", { name: `Select ${snap.entities.get(k)!.name}` }));
    fireEvent.click(screen.getByRole("button", { name: "Bottom" }));
    expect(onPlace).toHaveBeenCalledWith([k], snap.projection!.order.length + 1);
  });

  it("says 'Nothing ranked yet' with no evidence", () => {
    const { container } = setup([]);
    expect(screen.getByText("Nothing ranked yet.")).toBeTruthy();
    expect(container.querySelectorAll(".rank-row")).toHaveLength(0);
  });
});

describe("Ranking search", () => {
  const actions: Action[] = [
    { t: "judge", a: "b:4", b: "b:1", r: "a" },
    { t: "judge", a: "b:4", b: "b:2", r: "a" },
    { t: "judge", a: "b:2", b: "b:1", r: "a" },
  ];
  const setup = () => {
    const snap = makeSnapshot({ actions });
    const spies = { onInspect: vi.fn(), onPlace: vi.fn(), onTier: vi.fn(), onExclude: vi.fn(), onRankUnplaced: vi.fn() };
    const view = render(<Ranking snap={snap} selected={[]} setSelected={() => {}} {...spies} />);
    return { snap, ...view };
  };

  it("shows each ranked book once (no separate top-five podium)", () => {
    const { snap, container } = setup();
    for (const k of snap.projection!.order) {
      const name = snap.entities.get(k)!.name;
      const hits = [...container.querySelectorAll(".rank-row .row-text b")].filter((n) => n.textContent === name);
      expect(hits).toHaveLength(1);
    }
    expect(screen.queryAllByRole("button", { name: /^#\d/ })).toHaveLength(0);
  });

  it("says 'No matching books' for a search with no hits, and Clear search restores the list", () => {
    const { snap, container } = setup();
    fireEvent.change(screen.getByRole("textbox", { name: "Search this pile" }), { target: { value: "zzzz-no-such-book" } });
    expect(screen.getByText("No matching books")).toBeTruthy();
    expect(container.querySelectorAll(".rank-row")).toHaveLength(0);
    fireEvent.click(screen.getAllByRole("button", { name: /Clear search/ })[0]);
    expect(container.querySelectorAll(".rank-row")).toHaveLength(snap.projection!.order.length);
  });
});

// ------------------------------------------------------------------ Inspector

describe("Inspector", () => {
  const setup = (key: EntityKey, snapActions: Action[]) => {
    const snap = makeSnapshot({ actions: snapActions });
    const p = { onClose: vi.fn(), onCompare: vi.fn(), onPlace: vi.fn(), onTier: vi.fn(), onExclude: vi.fn(), onRestore: vi.fn(), onInspect: vi.fn() };
    render(<Inspector snap={snap} entityKey={key} {...p} />);
    return { snap, ...p };
  };

  it("'Use suggested tier' tiers only this book with the suggestion", () => {
    const { snap, onTier } = setup("b:4", [
      { t: "judge", a: "b:4", b: "b:1", r: "a" },
      { t: "judge", a: "b:4", b: "b:2", r: "a" },
      { t: "judge", a: "b:4", b: "b:3", r: "a" },
    ]);
    const suggested = snap.projection!.estimates["b:4"].suggested;
    expect(suggested).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use suggested tier" }));
    expect(onTier).toHaveBeenCalledTimes(1);
    expect(onTier).toHaveBeenCalledWith(["b:4"], suggested);
  });

  it("'Compare this book' calls onCompare with its key", () => {
    const { onCompare } = setup("b:3", []);
    fireEvent.click(screen.getByRole("button", { name: "Compare this book" }));
    expect(onCompare).toHaveBeenCalledWith("b:3");
  });

  it("offers to restore an excluded book", () => {
    const { onRestore } = setup("b:3", [{ t: "exclude", keys: ["b:3"] }]);
    expect(screen.queryByRole("button", { name: "Compare this book" })).toBeNull();
    expect(screen.getByText(/Excluded from this pile/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restore to this pile" }));
    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(onRestore).toHaveBeenCalledWith(["b:3"]);
  });
});

// ------------------------------------------------------------------ copy follows the pile's unit

describe("Copy follows the pile's unit", () => {
  const props = () => ({ onClose: vi.fn(), onCompare: vi.fn(), onPlace: vi.fn(), onTier: vi.fn(), onExclude: vi.fn(), onRestore: vi.fn(), onInspect: vi.fn() });

  it("Play names movies, never books, and shows no member count for single items", () => {
    const { container } = setupPlay({ question: "Which movie did you like more?" }, { unit: "movie" });
    expect(screen.getByRole("button", { name: "Movie 1, 2001" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Movie 2, 2002" })).toBeTruthy();
    expect(container.textContent).not.toMatch(/\bbooks?\b/i);
    fireEvent.keyDown(document.body, { key: "i" });
    const dialog = screen.getByRole("dialog", { name: "About these movies" });
    expect(dialog.textContent).not.toMatch(/grouped together|books/);
  });

  it("Play's empty round speaks of the pile's unit", () => {
    const actions: Action[] = [{ t: "exclude", keys: ["m:2", "m:3", "m:4", "m:5", "m:6"] }];
    setupPlay({}, { unit: "show", actions, round: { prompt: null } });
    expect(screen.getByText("Add at least two shows to compare.")).toBeTruthy();
  });

  it("Ranking rows for movies carry no '· 1 books' and the selection bar names movies", () => {
    const snap = makeSnapshot({ unit: "movie", actions: [{ t: "judge", a: "m:1", b: "m:2", r: "a" }, { t: "judge", a: "m:2", b: "m:3", r: "a" }] });
    function Harness() {
      const [selected, setSelected] = useState<EntityKey[]>([]);
      return <Ranking snap={snap} selected={selected} setSelected={setSelected} onInspect={vi.fn()} onPlace={vi.fn()} onTier={vi.fn()} onExclude={vi.fn()} onRankUnplaced={vi.fn()} />;
    }
    const { container } = render(<Harness />);
    expect(container.textContent).not.toMatch(/\bbooks?\b/i);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Movie 1" }));
    expect(screen.getByRole("toolbar", { name: "Selected movies" })).toBeTruthy();
  });

  it("an empty movie ranking asks for movie comparisons", () => {
    const snap = makeSnapshot({ unit: "movie" });
    render(<Ranking snap={snap} selected={[]} setSelected={vi.fn()} onInspect={vi.fn()} onPlace={vi.fn()} onTier={vi.fn()} onExclude={vi.fn()} onRankUnplaced={vi.fn()} />);
    expect(screen.getByText("Compare movies to build the ranking.")).toBeTruthy();
  });

  it("the Inspector shows source facts for a movie and never looks it up on Hardcover", async () => {
    // The book library holds a book with the same numeric id as the movie: it must not be used.
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.startsWith("/api/library") ? { books: [{ id: 1, title: "A Book", slug: "a-book", series: [], authors: [], removed: false }], next: null, lists: [], revision: 1, lastSyncedAt: null } : { error: "not_found" };
      return new Response(JSON.stringify(body), { status: url.startsWith("/api/library") ? 200 : 404 });
    });
    await reloadLibrary();
    const p = props();
    const { container } = render(<Inspector snap={makeSnapshot({ unit: "movie" })} entityKey="m:1" {...p} />);
    expect(screen.getByRole("complementary", { name: "Movie details" })).toBeTruthy();
    expect(screen.getByText("Trakt")).toBeTruthy();
    expect(screen.getByText("Times watched")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Hardcover/ })).toBeNull();
    expect(container.textContent).not.toMatch(/A Book|\bbooks?\b/i);
    fireEvent.click(screen.getByRole("button", { name: "Compare this movie" }));
    expect(p.onCompare).toHaveBeenCalledWith("m:1");
  });

  it("the same library does link a book pile's book to Hardcover", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ books: [{ id: 1, title: "A Book", slug: "a-book", series: [], authors: [], removed: false }], next: null, lists: [], revision: 1, lastSyncedAt: null }), { status: 200 }));
    await reloadLibrary();
    render(<Inspector snap={makeSnapshot()} entityKey="b:1" {...props()} />);
    expect(screen.getByRole("link", { name: /Hardcover/ })).toBeTruthy();
  });

  it("imported items read as items, with the file as their source", () => {
    render(<Inspector snap={makeSnapshot({ unit: "item" })} entityKey="m:2" {...props()} />);
    expect(screen.getByRole("complementary", { name: "Item details" })).toBeTruthy();
    expect(screen.getByText("Your imported file")).toBeTruthy();
    expect(screen.queryByText("Times watched")).toBeNull();
  });

  it("Quick tier's finish line names the unit", () => {
    render(<QuickTier snap={makeSnapshot({ unit: "episode", round: { goal: "quick", quick: [], prompt: null } })} onTier={vi.fn()} onSkip={vi.fn()} onUndo={vi.fn()} onDone={vi.fn()} />);
    expect(screen.getByText("Every episode in this round has a tier or was skipped.")).toBeTruthy();
  });

  it("book piles keep their book wording", () => {
    setupPlay();
    expect(screen.getByRole("button", { name: /Book 1 by Author 1/ })).toBeTruthy();
    cleanup();
    render(<Inspector snap={makeSnapshot()} entityKey="b:1" {...props()} />);
    expect(screen.getByRole("complementary", { name: "Book details" })).toBeTruthy();
  });
});

// ------------------------------------------------------------------ Landing sample

describe("Landing sample", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
  });
  const key = (k: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(document.body, { key: k, ...init });
  const left = () => fireEvent.click(document.querySelector(".cand.a .cand-pick")!);
  const right = () => fireEvent.click(document.querySelector(".cand.b .cand-pick")!);
  const rows = () => [...document.querySelectorAll(".sample-list li")].map((li) => li.textContent);

  it("ranks by wins: left, right, right gives Frankenstein two wins", () => {
    render(<Landing />);
    expect(screen.getByText("Sample · 1 of 3")).toBeTruthy();
    left();
    right();
    right();
    expect(screen.getByRole("heading", { name: "Your sample ranking" })).toBeTruthy();
    expect(rows()[0]).toMatch(/Frankenstein.*2 wins/);
    expect(rows()[1]).toMatch(/The Invisible Man.*1 win/);
    expect(rows()[2]).toMatch(/Dracula.*0 wins/);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Your sample ranking" }));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("three left picks are a three-way tie", () => {
    render(<Landing />);
    key("ArrowLeft");
    key("ArrowLeft");
    key("ArrowLeft");
    expect(screen.getByRole("heading", { name: "Three-way tie" })).toBeTruthy();
    expect(document.querySelector("ul.sample-list")).toBeTruthy();
    expect(rows().every((r) => /1 win\b/.test(r ?? ""))).toBe(true);
  });

  it("undo steps back from the result, and Try again resets", () => {
    render(<Landing />);
    const undo = screen.getByRole("button", { name: "Undo (Z)" }) as HTMLButtonElement;
    expect(undo.disabled).toBe(true);
    left();
    left();
    left();
    fireEvent.click(undo);
    expect(screen.getByText("Sample · 3 of 3")).toBeTruthy();
    right();
    expect(screen.getByRole("heading", { name: "Your sample ranking" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByText("Sample · 1 of 3")).toBeTruthy();
  });

  it("ignores key repeat and the second click of a double click", () => {
    render(<Landing />);
    key("ArrowLeft", { repeat: true });
    expect(screen.getByText("Sample · 1 of 3")).toBeTruthy();
    const btn = document.querySelector(".cand.a .cand-pick")!;
    fireEvent.click(btn, { detail: 1 });
    fireEvent.click(document.querySelector(".cand.a .cand-pick")!, { detail: 2 });
    expect(screen.getByText("Sample · 2 of 3")).toBeTruthy();
  });

  it("swipes pick once and swallow the following click; a cancelled swipe picks nothing", () => {
    render(<Landing />);
    const surface = document.querySelector<HTMLElement>(".play-surface")!;
    fireEvent.pointerDown(surface, { pointerId: 1, clientX: 200, clientY: 100, button: 0 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 320, clientY: 100 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 320, clientY: 100 });
    fireEvent.click(document.querySelector(".cand.a .cand-pick")!);
    expect(screen.getByText("Sample · 2 of 3")).toBeTruthy();

    const s2 = document.querySelector<HTMLElement>(".play-surface")!;
    fireEvent.pointerDown(s2, { pointerId: 2, clientX: 200, clientY: 100, button: 0 });
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 230, clientY: 100 });
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 230, clientY: 100 });
    expect(screen.getByText("Sample · 2 of 3")).toBeTruthy();
  });

  it("links Methodology before Privacy and Copyright, with a theme select, and keeps the sample actions", () => {
    const { container } = render(<Landing />);
    const foot = container.querySelector<HTMLElement>(".landing-foot")!;
    const links = within(foot).getAllByRole("link");
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Methodology", "/methodology"],
      ["Privacy", "/privacy"],
      ["Copyright", "/copyright"],
    ]);
    const select = within(foot).getByRole("combobox", { name: "Theme" }) as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(["System", "Light", "Dark"]);
    // The sample still plays, undoes and leads to sign-in.
    left();
    expect(screen.getByText("Sample · 2 of 3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo (Z)" }));
    expect(screen.getByText("Sample · 1 of 3")).toBeTruthy();
    fireEvent.click(within(foot).getByRole("button", { name: "Start ranking" }));
    expect(screen.getByRole("dialog", { name: "Start ranking" })).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("links sign-in to Hardcover and shows known sign-in errors only", () => {
    render(<Landing signin="denied" />);
    expect(screen.getByRole("status").textContent).toMatch(/cancelled on Hardcover/);
    fireEvent.click(screen.getByRole("button", { name: "Start ranking" }));
    expect(screen.getByRole("link", { name: "Continue with Hardcover" }).getAttribute("href")).toBe("/api/auth/start");
    cleanup();
    render(<Landing signin="bogus" />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("in the iOS app, Continue with Hardcover opens the system sign-in sheet instead of navigating", async () => {
    document.documentElement.dataset.platform = "ios";
    // The app's handler: the user backs out of the sign-in sheet.
    const postMessage = vi.fn(async (m: { type: string }) => (m.type === "authSession" ? { cancelled: true } : null));
    Object.assign(window, { webkit: { messageHandlers: { swipesort: { postMessage } } } });
    try {
      render(<Landing />);
      fireEvent.click(screen.getByRole("button", { name: "Start ranking" }));
      const link = screen.getByRole("link", { name: "Continue with Hardcover" });
      expect(link.getAttribute("href")).toBe("/api/auth/start");
      // fireEvent returns false when the default (following the link) was prevented.
      expect(fireEvent.click(link)).toBe(false);
      await waitFor(() => expect(postMessage).toHaveBeenCalledWith({ type: "authSession", url: `${window.location.origin}/api/auth/start?native=ios`, scheme: "swipesort" }));
    } finally {
      delete document.documentElement.dataset.platform;
      Reflect.deleteProperty(window, "webkit");
    }
  });
});
