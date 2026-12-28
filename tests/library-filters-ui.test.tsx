// @vitest-environment jsdom
// The library's filters: chips from medium up, one "Filters (n)" button and a sheet on compact.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Library } from "@/ui/Library";
import { installDomPolyfills, makeMediaItems, PHONE, resetViewport, setViewport } from "./ui-support";

const has = vi.hoisted(() => ({ books: true }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/client/shelves", () => ({ useShelves: () => ({ shelves: [], error: null, reload: () => Promise.resolve() }) }));
vi.mock("@/client/library", () => {
  const conn = { available: true, connected: true, state: "connected", username: "reader", lastSyncedAt: null };
  const book = (id: number, genre: string) => ({ id, title: `Book ${id}`, authors: [], genres: [genre], status: id === 1 ? 3 : 1, form: "novel", classification: "fiction", removed: false, image: null, labels: [], tags: [] });
  return {
    // With no Hardcover account and no books, the library opens on movies.
    useMe: () => ({ account: { id: "a" }, connections: { hardcover: has.books ? conn : { ...conn, state: "none" }, trakt: conn } }),
    useLibrary: () => ({ books: has.books ? [book(1, "Fantasy"), book(2, "Horror")] : [], loaded: true, error: null }),
    useMediaLibrary: () => ({ items: makeMediaItems("movie"), loaded: true, error: null }),
    reloadLibrary: () => Promise.resolve(),
    reloadMedia: () => Promise.resolve(),
  };
});

installDomPolyfills();
afterEach(() => {
  has.books = true;
  resetViewport();
  cleanup();
});

const count = () => document.querySelector(".lb-title .count")!.textContent;
const openFilters = () => fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));

describe("Library filters", () => {
  it("are chips from medium up", () => {
    setViewport({ width: 700 });
    render(<Library />);
    const chips = screen.getByRole("group", { name: "Filters" });
    for (const name of ["Status", "Form", "Fiction / Nonfiction", "Genre", "Unknown form"]) expect(within(chips).getByRole("button", { name })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Filters/ })).toBeNull();
  });

  it("are one button on a phone, which opens them all in a sheet and counts what is on", () => {
    setViewport(PHONE);
    render(<Library />);
    expect(screen.queryByRole("button", { name: "Genre" })).toBeNull();
    openFilters();
    const sheet = screen.getByRole("dialog", { name: "Filters" });
    for (const name of ["Status", "Form", "Fiction / Nonfiction", "Genre"]) expect(within(sheet).getByRole("group", { name })).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("checkbox", { name: /Fantasy/ }));
    expect(count()).toBe("1 of 2 books");
    fireEvent.click(within(sheet).getByRole("checkbox", { name: "Unknown form" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Filters (2)" })).toBeTruthy();
    openFilters();
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(count()).toBe("2 books");
    expect(screen.getByRole("button", { name: "Filters" })).toBeTruthy();
  });

  it("searches the genres inside the sheet", () => {
    setViewport(PHONE);
    render(<Library />);
    openFilters();
    fireEvent.change(screen.getByRole("textbox", { name: "Find genre" }), { target: { value: "hor" } });
    const genres = screen.getByRole("group", { name: "Genre" });
    expect(within(genres).queryByRole("checkbox", { name: /Fantasy/ })).toBeNull();
    expect(within(genres).getByRole("checkbox", { name: /Horror/ })).toBeTruthy();
  });

  it("keeps what is chosen when the window grows into chips", () => {
    setViewport(PHONE);
    render(<Library />);
    openFilters();
    fireEvent.click(screen.getByRole("checkbox", { name: /Fantasy/ }));
    setViewport({ width: 700 });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: /^Genre/ }).textContent).toBe("Genre1");
  });

  it("uses the same button and sheet for movies", () => {
    setViewport(PHONE);
    has.books = false;
    render(<Library />);
    openFilters();
    const sheet = screen.getByRole("dialog", { name: "Filters" });
    expect(within(sheet).getByRole("group", { name: "Watch status" })).toBeTruthy();
    fireEvent.click(within(within(sheet).getByRole("group", { name: "Genre" })).getByRole("checkbox", { name: /Drama/ }));
    expect(screen.getByRole("button", { name: "Filters (1)" })).toBeTruthy();
  });
});
