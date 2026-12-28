// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Action, EntityKey } from "@/domain/types";
import { TIERS } from "@/domain/types";
import { isDragActive } from "@/ui/dragState";
import { Tiers, type TiersProps } from "@/ui/Tiers";
import { ToastProvider } from "@/ui/primitives";
import { FakeServer, installDomPolyfills, KEYS, makeSnapshot, PHONE, resetViewport, setViewport } from "./ui-support";

installDomPolyfills();

beforeEach(() => {
  vi.stubGlobal("fetch", new FakeServer().fetch);
});
afterEach(() => {
  resetViewport();
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const place = (keys: EntityKey[], tier: "S" | "A" | "B" | "C" | "D" | "F"): Action => ({ t: "tier", keys, tier, before: null });

function setup(over: Partial<TiersProps> = {}, actions: Action[] = []) {
  const props: TiersProps = {
    snap: makeSnapshot({ actions }),
    mode: "mine",
    setMode: vi.fn(),
    selected: [],
    setSelected: vi.fn(),
    onTier: vi.fn(),
    onAccept: vi.fn(),
    onInspect: vi.fn(),
    onQuick: vi.fn(),
    ...over,
  };
  return { props, ...render(<Tiers {...props} />, { wrapper: ToastProvider }) };
}

function ranked(actions: Action[] = []) {
  const snap = makeSnapshot({ actions });
  const order = ["b:2", "b:1", "b:3"];
  const estimates = { ...snap.projection!.estimates };
  for (const [i, key] of order.entries()) estimates[key] = { ...estimates[key], mean: 3 - i, placed: true, suggested: (["A", "B", "C"] as const)[i] };
  return { ...snap, projection: { ...snap.projection!, order, unplaced: KEYS.filter((k) => !order.includes(k)), estimates } };
}

const cover = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}: suggested`) });
const key = (value: string, options: KeyboardEventInit = {}) => fireEvent.keyDown(window, { key: value, ...options });
const current = () => document.querySelector('.swarm-cover[aria-current="true"]');

describe("Suggested review", () => {
  it("starts with the strongest difference, announces it, and navigates without changing tiers", () => {
    const { props } = setup({ mode: "suggested", snap: ranked() });
    expect(current()).toBe(cover("Book 2"));
    const live = document.querySelector('[aria-live="polite"][aria-atomic="true"]');
    expect(live?.textContent).toMatch(/Book 2/);
    expect(live?.textContent).toMatch(/1 of 3/);
    key("ArrowRight");
    expect(current()).toBe(cover("Book 1"));
    key("ArrowLeft");
    expect(current()).toBe(cover("Book 2"));
    expect(props.onTier).not.toHaveBeenCalled();
  });

  it("assigns one item per key, accepts Enter and preserves the pass when estimates reorder", () => {
    const snap = ranked();
    const { props, rerender } = setup({ mode: "suggested", snap });
    key("c");
    expect(props.onTier).toHaveBeenCalledExactlyOnceWith(["b:2"], "C");
    expect(current()).toBe(cover("Book 1"));
    const updated = ranked([place(["b:2"], "C")]);
    updated.projection!.estimates["b:3"].mean = 10;
    rerender(<Tiers {...props} snap={updated} />);
    expect(current()).toBe(cover("Book 1"));
    key("Enter");
    expect(props.onTier).toHaveBeenLastCalledWith(["b:1"], "B");
    expect(current()).toBe(cover("Book 3"));
    key("A", { shiftKey: true });
    expect(props.onTier).toHaveBeenLastCalledWith(["b:3"], "A");
    expect(screen.getByText("Review complete")).toBeTruthy();
    key("ArrowLeft");
    expect(current()).toBe(cover("Book 3"));
  });

  it("does not dispatch when the chosen tier already matches", () => {
    const { props } = setup({ mode: "suggested", snap: ranked([place(["b:2"], "A")]) });
    fireEvent.click(screen.getByRole("button", { name: "All ranked" }));
    key("Enter");
    expect(props.onTier).not.toHaveBeenCalled();
    expect(current()).toBe(cover("Book 1"));
  });

  it("reviews a selected subset and bulk accepts only unresolved selections", () => {
    const { props, rerender } = setup({ mode: "suggested", snap: ranked() });
    fireEvent.click(cover("Book 2"), { shiftKey: true });
    fireEvent.click(cover("Book 3"));
    expect(current()).toBe(cover("Book 2"));
    key("f");
    expect(props.onTier).toHaveBeenCalledWith(["b:2"], "F");
    expect(current()).toBe(cover("Book 3"));
    rerender(<Tiers {...props} snap={ranked([place(["b:2"], "F")])} />);
    fireEvent.click(screen.getByRole("button", { name: /Accept 1 suggestion/ }));
    expect(props.onAccept).toHaveBeenCalledWith([{ tier: "C", keys: ["b:3"] }]);
    expect(screen.queryByRole("button", { name: "Clear selection" })).toBeNull();
  });

  it("clears a selection with Escape and ordinary cover clicks inspect", () => {
    const { props } = setup({ mode: "suggested", snap: ranked() });
    fireEvent.click(cover("Book 3"), { shiftKey: true });
    expect(screen.getByRole("button", { name: "Clear selection" })).toBeTruthy();
    key("Escape");
    expect(screen.queryByRole("button", { name: "Clear selection" })).toBeNull();
    fireEvent.click(cover("Book 1"));
    expect(props.onInspect).toHaveBeenCalledWith("b:1");
    expect(current()).toBe(cover("Book 1"));
  });

  it("ignores repeated decisions, modified keys, inputs and paused review", () => {
    const { props, rerender } = setup({ mode: "suggested", snap: ranked() });
    key("c", { repeat: true });
    key("c", { ctrlKey: true });
    key("ArrowRight", { shiftKey: true });
    const input = document.createElement("input");
    document.body.append(input);
    fireEvent.keyDown(input, { key: "c" });
    input.remove();
    expect(props.onTier).not.toHaveBeenCalled();
    expect(current()).toBe(cover("Book 2"));
    rerender(<Tiers {...props} reviewPaused />);
    key("c");
    expect(props.onTier).not.toHaveBeenCalled();
  });

  it("shows no-evidence and no-differences states, and removes shortcuts on leaving Suggested", () => {
    const { props, rerender } = setup({ mode: "suggested", snap: makeSnapshot() });
    expect(screen.getByText(/Compare .* to get suggestions/)).toBeTruthy();
    rerender(<Tiers {...props} snap={ranked([place(["b:2"], "A"), place(["b:1"], "B"), place(["b:3"], "C")])} />);
    expect(screen.getByText("No differences")).toBeTruthy();
    expect(screen.getByRole("button", { name: "All ranked" })).toBeTruthy();
    rerender(<Tiers {...props} mode="mine" snap={ranked()} />);
    key("c");
    expect(props.onTier).not.toHaveBeenCalled();
  });
});

describe("My tiers", () => {
  it("renders all six lanes with their counts and the untiered count", () => {
    setup({}, [place(["b:1", "b:2"], "S"), place(["b:3"], "F")]);
    const counts: Record<string, number> = { S: 2, A: 0, B: 0, C: 0, D: 0, F: 1 };
    expect(TIERS).toEqual(["S", "A", "B", "C", "D", "F"]);
    for (const t of TIERS) {
      const lane = screen.getByRole("listitem", { name: `${t} tier, ${counts[t]} books` });
      expect(within(lane).getByText(t)).toBeTruthy();
      expect(within(lane).getByText(String(counts[t]))).toBeTruthy();
    }
    expect(screen.getByRole("heading", { name: /No tier yet/ }).textContent).toContain("3");
    expect(screen.getByRole("region", { name: "No tier yet, 3 books" })).toBeTruthy();
    // One instruction for the whole board, not one per empty lane.
    expect(screen.queryByText("Drop books here")).toBeNull();
    expect(screen.getByRole("list", { name: "My tiers" }).getAttribute("aria-describedby")).toBeTruthy();
  });

  it("toggles between Larger covers and Fit board", () => {
    setup();
    const toggle = screen.getByRole("button", { name: /Larger covers/ });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    const back = screen.getByRole("button", { name: /Fit board/ });
    expect(back.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector(".board-wrap")?.getAttribute("data-size")).toBe("large");
    fireEvent.click(back);
    expect(screen.getByRole("button", { name: /Larger covers/ }).getAttribute("aria-pressed")).toBe("false");
    expect(document.querySelector(".board-wrap")?.getAttribute("data-size")).toBe("fit");
  });

  it("shows the selection actions in place of progress and size", () => {
    const { props } = setup({ selected: ["b:1", "b:2"] });
    const group = screen.getByRole("group", { name: "Selection" });
    expect(within(group).getByText("2 selected")).toBeTruthy();
    expect(within(group).getByRole("button", { name: /Move to/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Larger covers/ })).toBeNull();
    expect(screen.queryByText(/tiered$/)).toBeNull();
    fireEvent.click(within(group).getByRole("button", { name: "Clear" }));
    expect(props.setSelected).toHaveBeenCalledWith([]);
  });

  it("inspects a tile when nothing is selected, and selects it when something is", () => {
    const first = setup();
    fireEvent.click(screen.getByRole("button", { name: "Book 4, Author 4" }));
    expect(first.props.onInspect).toHaveBeenCalledWith("b:4");
    expect(first.props.setSelected).not.toHaveBeenCalled();
    cleanup();
    const second = setup({ selected: ["b:1"] });
    fireEvent.click(screen.getByRole("button", { name: "Book 4, Author 4" }));
    expect(second.props.setSelected).toHaveBeenCalledWith(["b:1", "b:4"]);
    expect(second.props.onInspect).not.toHaveBeenCalled();
  });

  it("keeps the tray as a target and says so when everything has a tier", () => {
    setup({}, [place(KEYS.slice(0, 3), "A"), place(KEYS.slice(3), "C")]);
    expect(screen.getByRole("heading", { name: /No tier yet/ }).textContent).toContain("0");
    expect(screen.getByText("Everything has a tier.")).toBeTruthy();
    expect(screen.getByRole("region", { name: "No tier yet, 0 books" })).toBeTruthy();
  });

  it("moves a tile to a tier from its menu, the way to move it without dragging", () => {
    const { props } = setup();
    fireEvent.contextMenu(screen.getByRole("button", { name: "Book 4, Author 4" }), { clientX: 40, clientY: 40 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to B tier" }));
    expect(props.onTier).toHaveBeenCalledWith(["b:4"], "B");
  });

  it("opens the same menu from the keyboard, and moves the whole selection when the tile is part of it", () => {
    const { props } = setup({ selected: ["b:1", "b:4"] });
    const tile = screen.getByRole("button", { name: "Book 4, Author 4" });
    tile.focus();
    fireEvent.keyDown(tile, { key: "ContextMenu" });
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to no tier" }));
    expect(props.onTier).toHaveBeenCalledWith(["b:1", "b:4"], null);
    expect(props.setSelected).toHaveBeenCalledWith([]);
  });

  it("offers Details in the tile menu", () => {
    const { props } = setup();
    fireEvent.contextMenu(screen.getByRole("button", { name: "Book 2, Author 2" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Details" }));
    expect(props.onInspect).toHaveBeenCalledWith("b:2");
  });

  it("the menu is an action sheet on a phone", () => {
    setViewport(PHONE);
    setup();
    fireEvent.contextMenu(screen.getByRole("button", { name: "Book 4, Author 4" }));
    expect(document.querySelector(".action-sheet")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  const finger = { pointerId: 1, pointerType: "touch", isPrimary: true, clientX: 40, clientY: 40 };
  const touches = [{ clientX: 40, clientY: 40 }];
  const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
  /** A finger lands on a tile: the browser sends the pointer event, then the touch event. */
  async function touch(name = "Book 4, Author 4") {
    vi.useFakeTimers();
    const tile = screen.getByRole("button", { name });
    await act(async () => {
      fireEvent.pointerDown(tile, finger);
      fireEvent.touchStart(tile, { touches });
    });
    return tile;
  }

  it("drags a tile after a 160ms hold, and leaves a quick swipe to scroll", async () => {
    const { props } = setup();
    const tile = await touch();
    await wait(100);
    expect(isDragActive()).toBe(false);
    await act(async () => void fireEvent.touchMove(tile, { touches: [{ clientX: 80, clientY: 40 }] }));
    await wait(200);
    expect(isDragActive()).toBe(false);
    await act(async () => void fireEvent.touchEnd(tile));
    await act(async () => void fireEvent.touchStart(tile, { touches }));
    await wait(160);
    expect(isDragActive()).toBe(true);
    await act(async () => void fireEvent.touchEnd(tile));
    await wait(50); // dnd-kit's click blocker comes off the document
    expect(props.onTier).not.toHaveBeenCalled();
  });

  it("opens the tile menu when a held finger lifts without having moved, not while it is down", async () => {
    setViewport(PHONE);
    const { props } = setup();
    const tile = await touch();
    await wait(600);
    expect(screen.queryByRole("menu")).toBeNull();
    let lift = true;
    await act(async () => {
      fireEvent.pointerUp(tile, finger);
      lift = fireEvent.touchEnd(tile);
    });
    await wait(50); // dnd-kit holds clicks back for a moment after a drag
    // The lift's touchend is cancelled, so no click reaches the sheet that just opened under it.
    expect(lift).toBe(false);
    expect(isDragActive()).toBe(false);
    expect(document.querySelector(".action-sheet")).not.toBeNull();
    fireEvent.click(tile);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to B tier" }));
    expect(props.onTier).toHaveBeenCalledExactlyOnceWith(["b:4"], "B");
  });

  it("cancels the menu once the finger moves, and never opens it for a tap", async () => {
    setup();
    const tile = await touch();
    await wait(600);
    fireEvent.pointerMove(tile, { ...finger, clientX: 80 });
    fireEvent.pointerUp(tile, { ...finger, clientX: 80 });
    await act(async () => void fireEvent.touchEnd(tile));
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.pointerDown(tile, finger);
    await wait(100);
    fireEvent.pointerUp(tile, finger);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.pointerDown(tile, finger);
    await wait(600);
    fireEvent.pointerCancel(tile, finger);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("on a phone on its side, taps pick a tier and menus are action sheets", () => {
    setViewport({ width: 844, height: 390, coarse: true, hover: false });
    const { props } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Book 4, Author 4" }));
    expect(props.onInspect).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Tier for Book 4" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.keyDown(screen.getByRole("button", { name: "Book 4, Author 4" }), { key: "ContextMenu" });
    expect(document.querySelector(".action-sheet")).not.toBeNull();
  });

  it("a short desktop window keeps the desktop behaviour", () => {
    setViewport({ width: 844, height: 390 });
    const { props } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Book 4, Author 4" }));
    expect(props.onInspect).toHaveBeenCalledWith("b:4");
  });

  it("ignores the contextmenu event Android raises during a touch long press, but not a mouse right-click after it", () => {
    setup();
    const tile = screen.getByRole("button", { name: "Book 4, Author 4" });
    fireEvent.pointerDown(tile, { pointerId: 1, pointerType: "touch" });
    const touchEvent = fireEvent.contextMenu(tile, { clientX: 40, clientY: 40 });
    expect(touchEvent).toBe(false);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.querySelector(".action-sheet")).toBeNull();
    fireEvent.pointerUp(tile, { pointerId: 1, pointerType: "touch" });
    fireEvent.pointerDown(tile, { pointerId: 2, pointerType: "mouse" });
    fireEvent.contextMenu(tile, { clientX: 40, clientY: 40 });
    expect(screen.getByRole("menu")).toBeTruthy();
  });

  it("ignores contextmenu while a drag is under way", async () => {
    setup();
    const tile = screen.getByRole("button", { name: "Book 4, Author 4" });
    tile.focus();
    await act(async () => void fireEvent.keyDown(tile, { code: "Space", key: " " }));
    fireEvent.contextMenu(tile, { clientX: 40, clientY: 40 });
    expect(screen.queryByRole("menu")).toBeNull();
    await act(async () => void fireEvent.keyDown(tile, { code: "Escape", key: "Escape" }));
  });

  it("starts Quick tier from the shared toolbar", () => {
    const { props } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Quick tier" }));
    expect(props.onQuick).toHaveBeenCalled();
  });

  it("a letter compares its tier once it holds two items", () => {
    const { props } = setup({ onCompareTier: vi.fn() }, [place(["b:1", "b:2"], "A"), place(["b:3"], "B")]);
    fireEvent.click(screen.getByRole("button", { name: "Sort within A, 2 books" }));
    expect(props.onCompareTier).toHaveBeenCalledWith("A");
    // With one, a tap says what is missing: a title alone never shows on a touch screen.
    const alone = screen.getByRole("button", { name: "Sort within B, 1 books" });
    expect(alone.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(alone);
    expect(props.onCompareTier).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Add at least two books to B to sort within it")).toBeTruthy();
  });

  it("offers a sorted tier's order without applying it", () => {
    const snap = ranked([place(["b:3", "b:1", "b:4", "b:2"], "A")]);
    const { props } = setup({ snap, onCompareTier: vi.fn(), sorted: "A", onSortedDone: vi.fn() });
    const panel = screen.getByRole("region", { name: "A tier by your comparisons" });
    // By estimate, with the one never compared last.
    expect(within(panel).getAllByRole("listitem").map((x) => x.textContent)).toEqual(["Book 2", "Book 1", "Book 3", "Book 4"]);
    expect(props.onTier).not.toHaveBeenCalled();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Sort within A, 4 books");
    fireEvent.click(within(panel).getByRole("button", { name: "Apply to row" }));
    expect(props.onTier).toHaveBeenCalledWith(["b:2", "b:1", "b:3", "b:4"], "A", null);
    fireEvent.click(within(panel).getByRole("button", { name: "Keep my order" }));
    expect(props.onSortedDone).toHaveBeenCalled();
  });

  it("says so when the row already matches", () => {
    setup({ snap: ranked([place(["b:2", "b:1", "b:3"], "A")]), onCompareTier: vi.fn(), sorted: "A" });
    expect(screen.getByText("Row A matches your comparisons.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Apply to row" })).toBeNull();
  });

  it("on a phone, tapping a cover offers its tier, and Details from there", () => {
    setViewport(PHONE);
    const { props } = setup({}, [place(["b:1"], "A")]);
    expect(screen.getByText(/Tap a cover to move it/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Book 4, Author 4" }));
    expect(props.onInspect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "C" }));
    expect(props.onTier).toHaveBeenCalledWith(["b:4"], "C");
    fireEvent.click(screen.getByRole("button", { name: "Book 1, Author 1" }));
    expect(screen.getByRole("button", { name: "A" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "A" }));
    expect(props.onTier).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Book 1, Author 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(props.onInspect).toHaveBeenCalledWith("b:1");
  });
});
