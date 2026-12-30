// @vitest-environment jsdom
// Choosing by hand: tap cards while scrolling; the picks outlive searches and views.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { MediaItem } from "@/domain/media";
import { copyForUnit } from "@/ui/copy";
import { PilePicker, type PilePickerProps } from "@/ui/PilePicker";
import { installDomPolyfills, makeMediaItems } from "./ui-support";

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 64, size: 64, end: (index + 1) * 64 })),
    getTotalSize: () => count * 64,
    measure: () => {},
  }),
}));

installDomPolyfills();
Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 400 });
afterEach(cleanup);

const [base] = makeMediaItems("movie");
const item = (id: number, title: string, over: Partial<MediaItem> = {}): MediaItem => ({ ...base, id, title, subtitle: [`Director ${id}`], ...over });
const ITEMS = [item(3, "Cargo"), item(1, "Alien"), item(4, "Dune"), item(2, "Dune"), item(9, "Gone", { removed: true })];

function setup(over: Partial<PilePickerProps> & { start?: number[] } = {}) {
  const { start = [], ...rest } = over;
  let picks = new Set(start);
  function Host() {
    const [picked, setPicked] = useState(picks);
    picks = picked;
    const toggle = (id: number) => setPicked((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])));
    return <PilePicker items={ITEMS} picked={picked} onToggle={toggle} onClear={() => setPicked(new Set())} error={null} copy={copyForUnit("movie")} {...rest} />;
  }
  render(<Host />);
  return { picks: () => [...picks] };
}
const wall = () => document.querySelector<HTMLElement>(".wall")!;
const cards = () => within(wall()).queryAllByRole("button");
const picked = () => cards().map((c) => c.getAttribute("aria-pressed") === "true");
const filter = (n: number) => screen.getByRole("button", { name: `${n} selected` });
const search = (value: string) => fireEvent.change(screen.getByLabelText("Search movies"), { target: { value } });

it("toggles whole cards where they are, telling same-titled items apart", () => {
  const { picks } = setup();
  expect(cards()).toHaveLength(4);
  expect(cards()[0].getAttribute("aria-label")).toMatch(/^Alien/);
  wall().scrollTop = 120;
  fireEvent.click(cards()[2]);
  expect(picked()).toEqual([false, false, true, false]);
  fireEvent.click(cards()[0]);
  expect(filter(2)).toBeTruthy();
  expect(wall().scrollTop).toBe(120);
  fireEvent.click(cards()[0]);
  fireEvent.click(cards()[1]);
  expect(picks()).toEqual([2, 3]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("keeps the picks through searches, and can show only them", () => {
  const { picks } = setup();
  search("alien");
  fireEvent.click(cards()[0]);
  wall().scrollTop = 80;
  search("  DIRECTOR 4 ");
  expect(wall().scrollTop).toBe(0);
  expect(cards()).toHaveLength(1);
  fireEvent.click(cards()[0]);
  search("zzz");
  expect(screen.getByText("No matches")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect(cards()).toHaveLength(4);
  fireEvent.click(filter(2));
  expect(cards()).toHaveLength(2);
  const gone = cards()[0];
  gone.focus();
  fireEvent.click(gone);
  expect(cards()).toHaveLength(1);
  expect(document.activeElement).toBe(wall());
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(screen.getByText("Nothing selected yet")).toBeTruthy();
  expect(picks()).toEqual([]);
});

it("counts only what the library has", () => {
  setup({ start: [1, 9, 77] });
  expect(filter(1)).toBeTruthy();
  cleanup();
  setup({ items: [] });
  expect(screen.getByText("Your library has no movies yet.")).toBeTruthy();
});
