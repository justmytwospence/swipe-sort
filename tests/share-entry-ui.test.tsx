// @vitest-environment jsdom
// `?share=1` (the app's Share button, or a link) opens the share dialog on its own.
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetStoreAccount, setStoreAccount } from "@/client/store";
import { ShelfPage } from "@/ui/Shelf";
import { FakeServer, installDomPolyfills, resetViewport } from "./ui-support";

const nav = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), query: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => nav,
  useSearchParams: () => new URLSearchParams(nav.query),
  usePathname: () => "/s/share",
}));

installDomPolyfills();

let fetchSpy: ReturnType<typeof vi.fn>;
let hold: Promise<void> | null;
beforeEach(() => {
  hold = null;
  const server = new FakeServer();
  fetchSpy = vi.fn(async (input: string, init?: RequestInit) => {
    if (hold && String(input).includes("/api/shelves/share")) await hold;
    return server.fetch(input, init);
  });
  vi.stubGlobal("fetch", fetchSpy);
  nav.replace.mockClear();
  setStoreAccount("share-entry-test");
});
afterEach(() => {
  delete document.documentElement.dataset.platform;
  resetViewport();
  cleanup();
  resetStoreAccount();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const dialog = () => screen.queryByRole("dialog", { name: /^Share / });
const published = () => fetchSpy.mock.calls.filter(([url, init]) => /\/share$/.test(String(url)) && (init as RequestInit | undefined)?.method === "POST");

describe("?share=1", () => {
  it("opens the dialog in a browser, drops only its own parameter and publishes nothing", async () => {
    nav.query = "view=insights&chart=ranges&share=1";
    const { rerender } = render(<ShelfPage id="share" />);
    await waitFor(() => expect(dialog()).toBeTruthy());
    expect(nav.replace).toHaveBeenCalledTimes(1);
    expect(nav.replace).toHaveBeenCalledWith("/s/share?view=insights&chart=ranges", { scroll: false });
    nav.query = "view=insights&chart=ranges";
    rerender(<ShelfPage id="share" />);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(dialog()).toBeNull();
    // Asking again is a new visit.
    nav.query = "share=1";
    rerender(<ShelfPage id="share" />);
    await waitFor(() => expect(dialog()).toBeTruthy());
    expect(nav.replace).toHaveBeenLastCalledWith("/s/share", { scroll: false });
    expect(published()).toHaveLength(0);
  });

  it("waits for a slow pile", async () => {
    nav.query = "share=1";
    let release = () => {};
    hold = new Promise((r) => (release = r));
    render(<ShelfPage id="share" />);
    await new Promise((r) => setTimeout(r, 20));
    expect(dialog()).toBeNull();
    expect(nav.replace).not.toHaveBeenCalled();
    release();
    await waitFor(() => expect(dialog()).toBeTruthy());
  });

  it("stays closed without the parameter", async () => {
    nav.query = "";
    render(<ShelfPage id="share" />);
    await screen.findByRole("button", { name: "Share" });
    expect(dialog()).toBeNull();
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("is the whole page in the app: dismissing leaves a way back in, not a ranking", async () => {
    document.documentElement.dataset.platform = "ios";
    nav.query = "share=1";
    render(<ShelfPage id="share" />);
    await waitFor(() => expect(dialog()).toBeTruthy());
    expect(nav.replace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(dialog()).toBeNull();
    expect(screen.getByRole("heading", { name: "Share" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Pile views" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open sharing" }));
    expect(dialog()).toBeTruthy();
    expect(published()).toHaveLength(0);
  });
});
