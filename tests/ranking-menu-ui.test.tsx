// @vitest-environment jsdom
// Ranking's non-drag ways to move a row: a keyboard-focusable handle and a menu on every row with "Move to…".
// And what a finger does: drag from the grip, hold an unranked cover.
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Action, EntityKey } from "@/domain/types";
import { isDragActive } from "@/ui/dragState";
import { Ranking } from "@/ui/Ranking";
import { FakeServer, installDomPolyfills, makeSnapshot, PHONE, resetViewport, setViewport } from "./ui-support";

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
});
afterEach(() => {
  resetViewport();
  cleanup();
  Reflect.deleteProperty(navigator, "share");
  Reflect.deleteProperty(navigator, "clipboard");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const actions: Action[] = [
  { t: "judge", a: "b:4", b: "b:1", r: "a" },
  { t: "judge", a: "b:4", b: "b:2", r: "a" },
  { t: "judge", a: "b:2", b: "b:1", r: "a" },
  { t: "judge", a: "b:1", b: "b:3", r: "a" },
];

function ranking() {
  const snap = makeSnapshot({ actions });
  const spies = { onInspect: vi.fn(), onPlace: vi.fn(), onTier: vi.fn(), onExclude: vi.fn(), onRankUnplaced: vi.fn() };
  function Harness() {
    const [selected, setSelected] = useState<EntityKey[]>([]);
    return <Ranking snap={snap} selected={selected} setSelected={setSelected} {...spies} />;
  }
  render(<Harness />);
  return { snap, ...spies };
}
const row = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });

describe("Ranking rows", () => {
  it("places virtual rows with `top`, not a transform (dnd-kit measures a dragged row without its transform)", () => {
    ranking();
    const rows = [...document.querySelectorAll<HTMLElement>(".rank-row")];
    expect(rows.map((r) => [r.style.top, r.style.transform])).toEqual([["0px", ""], ["64px", ""], ["128px", ""], ["192px", ""]]);
  });

  it("each row's drag handle can be reached with Tab (keyboard drag needs a focusable handle)", () => {
    const { snap } = ranking();
    const handle = screen.getByRole("button", { name: `Drag ${snap.entities.get(snap.projection!.order[0])!.name}` });
    expect(handle.getAttribute("tabindex")).not.toBe("-1");
    expect(handle.getAttribute("aria-roledescription")).toBe("draggable");
  });

  it("'Move to…' from a row's menu asks for a position and places just that row", () => {
    const { snap, onPlace } = ranking();
    const k = snap.projection!.order[0];
    fireEvent.contextMenu(row(snap.entities.get(k)!.name), { clientX: 100, clientY: 100 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to…" }));
    const dialog = screen.getByRole("dialog", { name: "Move to position" });
    fireEvent.change(within(dialog).getByRole("spinbutton"), { target: { value: "3" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Move" }));
    expect(onPlace).toHaveBeenCalledExactlyOnceWith([k], 3);
  });

  it("'Move to top' and 'Move to bottom' need no typing", () => {
    const { snap, onPlace } = ranking();
    const order = snap.projection!.order;
    fireEvent.contextMenu(row(snap.entities.get(order[2])!.name));
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to top" }));
    expect(onPlace).toHaveBeenLastCalledWith([order[2]], 1);
    fireEvent.contextMenu(row(snap.entities.get(order[1])!.name));
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to bottom" }));
    expect(onPlace).toHaveBeenLastCalledWith([order[1]], order.length + 1);
  });

  it("opens from the keyboard and acts on the whole selection when the row is in it", () => {
    const { snap, onPlace } = ranking();
    const [k0, k1] = snap.projection!.order;
    fireEvent.click(screen.getByRole("checkbox", { name: `Select ${snap.entities.get(k0)!.name}` }));
    fireEvent.click(screen.getByRole("checkbox", { name: `Select ${snap.entities.get(k1)!.name}` }));
    const button = row(snap.entities.get(k1)!.name);
    button.focus();
    fireEvent.keyDown(button, { key: "F10", shiftKey: true });
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to top" }));
    expect(onPlace).toHaveBeenCalledWith([k0, k1], 1);
  });

  it("is an action sheet on a phone, with Details and Exclude as well", () => {
    setViewport(PHONE);
    const { snap, onInspect, onExclude } = ranking();
    const k = snap.projection!.order[0];
    fireEvent.contextMenu(row(snap.entities.get(k)!.name));
    expect(document.querySelector(".action-sheet")).not.toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Details" }));
    expect(onInspect).toHaveBeenCalledWith(k);
    fireEvent.contextMenu(row(snap.entities.get(k)!.name));
    fireEvent.click(screen.getByRole("menuitem", { name: "Exclude from pile" }));
    expect(onExclude).toHaveBeenCalledWith([k]);
  });
});

const at = (clientY: number) => ({ touches: [{ clientX: 40, clientY }] });
const finger = { pointerId: 1, pointerType: "touch", isPrimary: true, clientX: 40, clientY: 40 };
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

/** jsdom has no layout: 64px rows in a list at y=100, and a drag card the size of the row it left. */
function stubLayout() {
  const box = (top: number, height: number) => ({ x: 0, y: top, left: 0, top, width: 390, height, right: 390, bottom: top + height, toJSON: () => ({}) }) as DOMRect;
  const nth = (el: Element) => [...document.querySelectorAll(".rank-row")].indexOf(el);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.classList.contains("rank-list")) return box(100, 256);
    if (this.classList.contains("rank-row")) return box(100 + 64 * nth(this), 64);
    const row = this.classList.contains("drag-ghost") && document.querySelector(".rank-row.dim");
    return row ? box(100 + 64 * nth(row), 64) : box(0, 0);
  });
}

describe("Ranking by touch", () => {
  const grip = (name: string) => screen.getByRole("button", { name: `Drag ${name}` });

  it("drags a row from its grip at once", async () => {
    setViewport(PHONE);
    stubLayout();
    vi.useFakeTimers();
    const { snap, onPlace } = ranking();
    const k = snap.projection!.order[0];
    const handle = grip(snap.entities.get(k)!.name);
    await act(async () => {
      fireEvent.pointerDown(handle, { ...finger, clientY: 132 });
      fireEvent.touchStart(handle, at(132));
    });
    expect(isDragActive()).toBe(true);
    await wait(50);
    await act(async () => void fireEvent.touchMove(handle, at(260)));
    await wait(50);
    await act(async () => void fireEvent.touchEnd(handle));
    await wait(50); // dnd-kit's click blocker comes off the document
    expect(isDragActive()).toBe(false);
    expect(onPlace).toHaveBeenCalledExactlyOnceWith([k], 3);
  });

  it("places nothing when a finger only touches the grip", async () => {
    stubLayout();
    vi.useFakeTimers();
    const { snap, onPlace } = ranking();
    const handle = grip(snap.entities.get(snap.projection!.order[1])!.name);
    await act(async () => void fireEvent.touchStart(handle, at(196)));
    await wait(50);
    await act(async () => void fireEvent.touchEnd(handle));
    await wait(50);
    expect(isDragActive()).toBe(false);
    expect(onPlace).not.toHaveBeenCalled();
  });

  it("opens an unranked cover's menu when a held finger lifts, with 'Move to…'", async () => {
    setViewport(PHONE);
    vi.useFakeTimers();
    const { onPlace, onInspect } = ranking();
    const item = screen.getByRole("button", { name: "Book 5, not ranked yet" });
    await act(async () => {
      fireEvent.pointerDown(item, finger);
      fireEvent.touchStart(item, at(40));
    });
    await wait(160);
    expect(isDragActive()).toBe(true);
    await wait(440);
    expect(screen.queryByRole("menu")).toBeNull();
    await act(async () => {
      fireEvent.pointerUp(item, finger);
      fireEvent.touchEnd(item);
    });
    await wait(50); // dnd-kit holds clicks back for a moment after a drag
    expect(isDragActive()).toBe(false);
    expect(document.querySelector(".action-sheet")).not.toBeNull();
    expect(onPlace).not.toHaveBeenCalled();
    fireEvent.click(item);
    expect(onInspect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to…" }));
    const dialog = screen.getByRole("dialog", { name: "Move to position" });
    fireEvent.change(within(dialog).getByRole("spinbutton"), { target: { value: "2" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Move" }));
    expect(onPlace).toHaveBeenCalledExactlyOnceWith(["b:5"], 2);
  });

  it("opens no menu for an unranked cover once the finger moves", async () => {
    vi.useFakeTimers();
    ranking();
    const item = screen.getByRole("button", { name: "Book 5, not ranked yet" });
    fireEvent.pointerDown(item, finger);
    await wait(600);
    fireEvent.pointerMove(item, { ...finger, clientY: 90 });
    fireEvent.pointerUp(item, { ...finger, clientY: 90 });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens an unranked cover's menu from the keyboard and by right-click", () => {
    ranking();
    const item = screen.getByRole("button", { name: "Book 6, not ranked yet" });
    fireEvent.keyDown(item, { key: "ContextMenu" });
    expect(screen.getByRole("menuitem", { name: "Move to…" })).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    fireEvent.pointerDown(item, { pointerId: 2, pointerType: "mouse" });
    fireEvent.contextMenu(item);
    expect(screen.getByRole("menuitem", { name: "Move to…" })).toBeTruthy();
  });
});

describe("workspace.css", () => {
  const css = readFileSync("src/ui/workspace.css", "utf8");

  it("keeps the grip in narrow panes, with a 44px target", () => {
    const narrow = css.slice(css.indexOf("@container ws (max-width: 679px)"), css.indexOf("/* ------------------------------------------------------------------ inspector"));
    expect(narrow).not.toMatch(/\.row-handle,\s*\.row-range[^{]*\{\s*display: none/);
    expect(narrow).toMatch(/\.row-handle \{\s*width: 44px;/);
  });

  it("switches its layout only on size classes", () => {
    const widths = [...css.matchAll(/@media \((?:max|min)-width: (\d+)px\)/g)].map((m) => m[1]);
    expect(widths.filter((w) => !["599", "600", "839", "840", "1199", "1200"].includes(w))).toEqual([]);
  });
});
