// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Action, EntityKey } from "@/domain/types";
import { TIERS } from "@/domain/types";
import { Tiers, type TiersProps } from "@/ui/Tiers";
import { FakeServer, installDomPolyfills, KEYS, makeSnapshot } from "./ui-support";

installDomPolyfills();

beforeEach(() => {
  vi.stubGlobal("fetch", new FakeServer().fetch);
});
afterEach(() => {
  cleanup();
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
  return { props, ...render(<Tiers {...props} />) };
}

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

  it("starts Quick tier from the shared toolbar", () => {
    const { props } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Quick tier" }));
    expect(props.onQuick).toHaveBeenCalled();
  });
});
