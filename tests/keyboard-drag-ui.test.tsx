// @vitest-environment jsdom
// Keyboard drag in both views: focus the handle or tile, Space to pick up, arrows to move, Space to
// drop. jsdom has no layout, so a stub gives rows and tiles the rects the real CSS would.
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Action, EntityKey, Tier } from "@/domain/types";
import { Ranking } from "@/ui/Ranking";
import { isDragActive } from "@/ui/dragState";
import { Tiers } from "@/ui/Tiers";
import { FakeServer, installDomPolyfills, makeSnapshot } from "./ui-support";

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
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const box = (left: number, top: number, width: number, height: number) => ({ x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON: () => ({}) }) as DOMRect;
const empty = box(0, 0, 0, 0);
const indexIn = (el: Element, cls: string) => [...(el.parentElement?.children ?? [])].filter((c) => c.classList.contains(cls)).indexOf(el);

/** Rows are 64px in a list at y=100; the drag overlay is a 69px-tall card at the dragged row's top. */
function stubRankingLayout() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.classList.contains("rank-list")) return box(0, 100, 600, 64 * this.children.length);
    if (this.classList.contains("rank-row")) return box(0, 100 + 64 * indexIn(this, "rank-row"), 600, 64);
    if (this.classList.contains("drag-ghost")) {
      const row = document.querySelector(".rank-row.dim");
      return box(0, row ? 100 + 64 * indexIn(row, "rank-row") : 0, 600, 69);
    }
    return empty;
  });
}

/** Tiles are 48x72 with a 4px gap, in lanes 100px apart (tier rows S..F, then the tray). */
const LANE_Y: Record<string, number> = { "tier-tiles": 0, "tray-tiles": 700 };
function stubTierLayout() {
  const laneTop = (lane: Element) => {
    if (lane.classList.contains("tray-tiles")) return LANE_Y["tray-tiles"];
    const rows = [...document.querySelectorAll(".tier-row")];
    return 100 * rows.indexOf(lane.closest(".tier-row")!);
  };
  const tile = (el: Element) => box(60 + 52 * indexIn(el, "tile"), laneTop(el.parentElement!) + 10, 48, 72);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.classList.contains("tile")) return tile(this);
    if (this.classList.contains("tier-tiles") || this.classList.contains("tray-tiles")) return box(60, laneTop(this), 800, 100);
    if (this.classList.contains("tier-row")) return box(0, laneTop(this.querySelector(".tier-tiles")!), 900, 100);
    if (this.classList.contains("untiered")) return box(0, LANE_Y["tray-tiles"], 900, 100);
    if (this.classList.contains("tile-ghost")) {
      const dragged = document.querySelector(".tile.dim");
      return dragged ? tile(dragged) : empty;
    }
    return empty;
  });
}

const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
async function pickUp(el: HTMLElement) {
  el.focus();
  await act(async () => void fireEvent.keyDown(el, { code: "Space", key: " " }));
  await tick();
}
const press = async (code: string) => {
  await act(async () => void fireEvent.keyDown(document, { code, key: code }));
  await tick();
};
const live = () => document.querySelector('[role="status"]')?.textContent ?? "";

// ------------------------------------------------------------------ Ranking

const rankedActions: Action[] = [
  { t: "judge", a: "b:4", b: "b:1", r: "a" },
  { t: "judge", a: "b:4", b: "b:2", r: "a" },
  { t: "judge", a: "b:2", b: "b:1", r: "a" },
  { t: "judge", a: "b:1", b: "b:3", r: "a" },
];

function ranking() {
  const snap = makeSnapshot({ actions: rankedActions });
  const spies = { onInspect: vi.fn(), onPlace: vi.fn(), onTier: vi.fn(), onExclude: vi.fn(), onRankUnplaced: vi.fn() };
  function Harness() {
    const [selected, setSelected] = useState<EntityKey[]>([]);
    return <Ranking snap={snap} selected={selected} setSelected={setSelected} {...spies} />;
  }
  render(<Harness />);
  const order = snap.projection!.order;
  const handle = (k: EntityKey) => screen.getByRole("button", { name: `Drag ${snap.entities.get(k)!.name}` });
  return { snap, order, handle, ...spies };
}

describe("Ranking keyboard drag", () => {
  beforeEach(stubRankingLayout);

  it("one Up press moves the row up one place (the first press is not lost to the overlay's geometry)", async () => {
    const { order, handle, onPlace } = ranking();
    await pickUp(handle(order[2]));
    await press("ArrowUp");
    await press("Space");
    expect(onPlace).toHaveBeenCalledExactlyOnceWith([order[2]], 2);
  });

  it("one Down press moves the row down one place", async () => {
    const { order, handle, onPlace } = ranking();
    await pickUp(handle(order[1]));
    await press("ArrowDown");
    await press("Space");
    expect(onPlace).toHaveBeenCalledExactlyOnceWith([order[1]], 3);
  });

  it("each press is one place, both ways, and the ends hold", async () => {
    const { order, handle, onPlace } = ranking();
    await pickUp(handle(order[0]));
    await press("ArrowDown");
    await press("ArrowDown");
    await press("Space");
    expect(onPlace).toHaveBeenLastCalledWith([order[0]], 3);
    await pickUp(handle(order[3]));
    await press("ArrowUp");
    await press("ArrowUp");
    await press("ArrowUp");
    await press("ArrowUp");
    await press("Space");
    expect(onPlace).toHaveBeenLastCalledWith([order[3]], 1);
    const calls = onPlace.mock.calls.length;
    await pickUp(handle(order[3]));
    await press("ArrowDown");
    await press("Space");
    expect(onPlace.mock.calls.length).toBe(calls);
  });

  it("announces entity names and the target position, never ids", async () => {
    const { snap, order, handle } = ranking();
    const name = snap.entities.get(order[2])!.name;
    expect(handle(order[2]).getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(handle(order[2]).getAttribute("aria-describedby")!)?.textContent).toBe("Press Space to pick up. Use the arrow keys to move, Space to drop, Escape to cancel.");
    await pickUp(handle(order[2]));
    expect(live()).toBe(`Picked up ${name}, at position 3 of 4.`);
    await press("ArrowUp");
    expect(live()).toBe(`${name}: position 2 of 4.`);
    await press("Space");
    expect(live()).toBe(`Dropped ${name} at position 2 of 4.`);
    expect(live()).not.toMatch(/b:\d/);
  });

  it("announces a cancel by name", async () => {
    const { snap, order, handle } = ranking();
    await pickUp(handle(order[1]));
    await press("Escape");
    expect(live()).toBe(`Cancelled. ${snap.entities.get(order[1])!.name} stays at position 2 of 4.`);
    expect(isDragActive()).toBe(false);
  });
});

// ------------------------------------------------------------------ Tiers

const tierSet = (keys: EntityKey[], tier: Tier): Action => ({ t: "tier", keys, tier, before: null });

function tiers(actions: Action[]) {
  const snap = makeSnapshot({ actions });
  const onTier = vi.fn();
  render(<Tiers snap={snap} mode="mine" setMode={vi.fn()} selected={[]} setSelected={vi.fn()} onTier={onTier} onAccept={vi.fn()} onInspect={vi.fn()} onQuick={vi.fn()} />);
  const tile = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });
  return { snap, onTier, tile };
}

describe("Tiers keyboard drag", () => {
  beforeEach(stubTierLayout);
  // A holds Book 1, Book 2, Book 3 in that order; Book 4 is untiered.
  const A = [tierSet(["b:1"], "A"), tierSet(["b:2"], "A"), tierSet(["b:3"], "A")];

  it("Right moves a tile past the next one (before the one beyond it)", async () => {
    const { tile, onTier } = tiers(A);
    await pickUp(tile("Book 1"));
    await press("ArrowRight");
    await press("Space");
    expect(onTier).toHaveBeenCalledExactlyOnceWith(["b:1"], "A", "b:3");
  });

  it("Right from the second tile lands after the last: the end of the tier", async () => {
    const { tile, onTier } = tiers(A);
    await pickUp(tile("Book 2"));
    await press("ArrowRight");
    await press("Space");
    expect(onTier).toHaveBeenCalledExactlyOnceWith(["b:2"], "A", null);
  });

  it("Left moves a tile before the previous one", async () => {
    const { tile, onTier } = tiers(A);
    await pickUp(tile("Book 3"));
    await press("ArrowLeft");
    await press("Space");
    expect(onTier).toHaveBeenCalledExactlyOnceWith(["b:3"], "A", "b:2");
  });

  it("keeps stepping one place per press, in both directions", async () => {
    const { tile, onTier } = tiers([...A, tierSet(["b:4"], "A")]);
    await pickUp(tile("Book 1"));
    await press("ArrowRight");
    await press("ArrowRight");
    await press("Space");
    expect(onTier).toHaveBeenLastCalledWith(["b:1"], "A", "b:4");
    await pickUp(tile("Book 4"));
    await press("ArrowLeft");
    await press("ArrowLeft");
    await press("Space");
    expect(onTier).toHaveBeenLastCalledWith(["b:4"], "A", "b:2");
  });

  it("Right from the last tile and Left from the first stay where they are", async () => {
    const { tile, onTier } = tiers(A);
    await pickUp(tile("Book 3"));
    await press("ArrowRight");
    await press("Space");
    expect(onTier).not.toHaveBeenCalled();
    await pickUp(tile("Book 1"));
    await press("ArrowLeft");
    await press("Space");
    expect(onTier).not.toHaveBeenCalled();
  });

  it("announces the tier and the tile it lands before, by name", async () => {
    const { snap, tile } = tiers(A);
    const name = (k: string) => snap.entities.get(k)!.name;
    expect(tile(name("b:1")).getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(tile(name("b:1")).getAttribute("aria-describedby")!)?.textContent).toBe("Press Space to pick up. Use the arrow keys to move, Space to drop, Escape to cancel.");
    await pickUp(tile(name("b:1")));
    expect(live()).toBe(`Picked up ${name("b:1")}, in tier A.`);
    await press("ArrowRight");
    expect(live()).toBe(`${name("b:1")}: tier A, before ${name("b:3")}.`);
    await press("ArrowRight");
    expect(live()).toBe(`${name("b:1")}: end of tier A.`);
    await press("Space");
    expect(live()).toBe(`Dropped ${name("b:1")}: end of tier A.`);
    expect(live()).not.toMatch(/b:\d/);
  });
});
