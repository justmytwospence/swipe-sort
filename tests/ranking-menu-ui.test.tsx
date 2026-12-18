// @vitest-environment jsdom
// Ranking's non-drag ways to move a row: a keyboard-focusable handle and a menu on every row with "Move to…".
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Action, EntityKey } from "@/domain/types";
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
