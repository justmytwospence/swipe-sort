// @vitest-environment jsdom
// Workspace shortcuts yield to a keyboard drag: Escape cancels the drag and nothing else, and the
// view, undo and continue keys do nothing while a tile is picked up.
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetStoreAccount, setStoreAccount } from "@/client/store";
import { isDragActive } from "@/ui/dragState";
import { ShelfPage } from "@/ui/Shelf";
import { FakeServer, installDomPolyfills, resetViewport } from "./ui-support";

const nav = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => nav,
  useSearchParams: () => new URLSearchParams({ view: "tiers" }),
  usePathname: () => "/s/drag",
}));

installDomPolyfills();

let fetchSpy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchSpy = vi.fn(new FakeServer().fetch);
  vi.stubGlobal("fetch", fetchSpy);
  nav.replace.mockClear();
  setStoreAccount("drag-shortcuts-test");
});
afterEach(() => {
  resetViewport();
  cleanup();
  resetStoreAccount();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const press = async (code: string, key = code) => {
  await act(async () => void fireEvent.keyDown(document.body, { code, key }));
  await tick();
};
const posted = (suffix: string) => fetchSpy.mock.calls.filter(([input, init]) => String(input).endsWith(suffix) && (init as RequestInit | undefined)?.method === "POST");

async function pickUp(name: RegExp) {
  const tile = await screen.findByRole("button", { name });
  tile.focus();
  await act(async () => void fireEvent.keyDown(tile, { code: "Space", key: " " }));
  await tick();
  expect(isDragActive()).toBe(true);
  return tile;
}

describe("shortcuts during a keyboard drag", () => {
  it("Escape cancels the drag and keeps the selection", async () => {
    render(<ShelfPage id="drag" />);
    const tile = await screen.findByRole("button", { name: /^Book 1/ });
    fireEvent.click(tile, { shiftKey: true });
    expect(await screen.findByText("1 selected")).toBeTruthy();
    await pickUp(/^Book 1/);
    await press("Escape", "Escape");
    expect(isDragActive()).toBe(false);
    expect(screen.getByText("1 selected")).toBeTruthy();
  });

  it("Escape cancels the drag and keeps the Inspector open", async () => {
    render(<ShelfPage id="drag" />);
    fireEvent.click(await screen.findByRole("button", { name: /^Book 1/ }));
    await screen.findByRole("complementary", { name: "Book details" });
    await pickUp(/^Book 2/);
    await press("Escape", "Escape");
    expect(isDragActive()).toBe(false);
    expect(screen.getByRole("complementary", { name: "Book details" })).toBeTruthy();
  });

  it("1-4, z and c do nothing mid-drag, and work again once it is dropped", async () => {
    render(<ShelfPage id="drag" />);
    await pickUp(/^Book 1/);
    for (const k of ["1", "2", "3", "4", "z", "c"]) await press(`Key${k.toUpperCase()}`, k);
    expect(nav.replace).not.toHaveBeenCalled();
    expect(posted("/round")).toHaveLength(0);
    expect(posted("/actions")).toHaveLength(0);
    await press("Escape", "Escape");
    await press("Digit1", "1");
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/s/drag", { scroll: false }));
  });
});
