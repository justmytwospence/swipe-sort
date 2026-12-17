// @vitest-environment jsdom
// Methodology is a direct destination: the rail, the mobile tab bar and Account link to it, the
// immersive comparison screens stay navigation-free, and Account keeps its existing controls with
// Appearance first.
import "fake-indexeddb/auto";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "@/client/library";
import type { PublicShelf as PublicShelfData } from "@/domain/types";
import { Account } from "@/ui/Account";
import { PublicBody, PublicShelf } from "@/ui/PublicShelf";
import { Shell } from "@/ui/Shell";
import { installDomPolyfills } from "./ui-support";

const nav = vi.hoisted(() => ({ path: "/" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.path,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));

const me: Me = {
  account: { id: "00000000-0000-4000-8000-0000000000ab", username: "reader", grantLost: false, lastSyncedAt: null, libraryRevision: 1, recentAuth: true },
  connections: {
    hardcover: { available: true, state: "connected", connected: true, username: "reader", lastSyncedAt: new Date(0).toISOString() },
    trakt: { available: true, state: "none", connected: false, username: null, lastSyncedAt: null },
  },
  passkeys: [{ id: "pk1", createdAt: new Date(0).toISOString(), lastUsedAt: null }],
  publishing: false,
};

const sync = { status: null, running: false, error: null, start: vi.fn(), resume: vi.fn() };
vi.mock("@/client/library", () => ({
  useMe: () => me,
  useSync: () => sync,
  useAutoSync: () => {},
  reloadLibrary: () => Promise.resolve(),
  loadMe: () => Promise.resolve(me),
}));
vi.mock("@/client/trakt", () => ({ useTraktSync: () => sync, useTraktAutoSync: () => {} }));
vi.mock("@/client/shelves", () => ({
  useShelves: () => ({ shelves: [{ id: "p1", name: "Best sci-fi" }], error: null, reload: () => Promise.resolve() }),
  reloadShelves: () => Promise.resolve(),
}));

installDomPolyfills();

beforeEach(() => {
  nav.path = "/";
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("offline"))));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const links = (el: HTMLElement) => within(el).getAllByRole("link").map((a) => [a.textContent?.trim(), a.getAttribute("href")]);
const navs = () => {
  const [rail, tabbar] = screen.getAllByRole("navigation", { name: "Main" });
  expect(rail.classList.contains("rail")).toBe(true);
  expect(tabbar.classList.contains("tabbar")).toBe(true);
  return { rail, tabbar };
};

describe("Shell navigation", () => {
  it("the rail links Methodology right after Library, before recent piles and the account", () => {
    render(
      <Shell>
        <p>page</p>
      </Shell>,
    );
    const { rail } = navs();
    expect(links(rail)).toEqual([
      ["SwipeSort", "/"],
      ["Piles", "/"],
      ["Library", "/library"],
      ["Methodology", "/methodology"],
      ["Best sci-fi", "/s/p1"],
      ["reader", "/account"],
    ]);
    expect(within(rail).getByRole("link", { name: "Methodology" }).querySelector("svg")).toBeTruthy();
    // The sync action still sits above the account link.
    expect(within(rail).getByRole("button", { name: /Sync/ })).toBeTruthy();
  });

  it("the mobile tab bar has four destinations: Piles, Library, Methodology, Account", () => {
    nav.path = "/library";
    render(
      <Shell>
        <p>page</p>
      </Shell>,
    );
    const { tabbar } = navs();
    expect(links(tabbar)).toEqual([
      ["Piles", "/"],
      ["Library", "/library"],
      ["Methodology", "/methodology"],
      ["Account", "/account"],
    ]);
    const current = within(tabbar)
      .getAllByRole("link")
      .filter((a) => a.getAttribute("aria-current") === "page")
      .map((a) => a.textContent);
    expect(current).toEqual(["Library"]);
  });

  it("marks Methodology current on its own path", () => {
    nav.path = "/methodology";
    render(
      <Shell>
        <p>page</p>
      </Shell>,
    );
    const { rail, tabbar } = navs();
    for (const el of [rail, tabbar]) expect(within(el).getByRole("link", { name: "Methodology" }).getAttribute("aria-current")).toBe("page");
  });

  it("immersive screens have no navigation", () => {
    render(
      <Shell immersive>
        <p>compare</p>
      </Shell>,
    );
    expect(screen.queryAllByRole("navigation")).toHaveLength(0);
    expect(screen.queryByRole("link", { name: "Methodology" })).toBeNull();
    expect(screen.getByText("compare")).toBeTruthy();
  });
});

describe("Public share page", () => {
  it("links Methodology from the footer, outside the shared body the preview shows", () => {
    const shelf: PublicShelfData = {
      title: "Favourites",
      question: null,
      scope: { kind: "ranking" },
      entries: [{ rank: 1, tier: null, title: "Book 1", authors: ["Author 1"], covers: [], members: 1 }],
      publishedAt: new Date(0).toISOString(),
    };
    const { container } = render(<PublicShelf shelf={shelf} takedownEmail={null} />);
    const link = screen.getByRole("link", { name: "Methodology" });
    expect(link.getAttribute("href")).toBe("/methodology");
    expect(container.querySelector(".pub-foot")!.contains(link)).toBe(true);
    expect(container.querySelector(".pub-body")!.contains(link)).toBe(false);
    cleanup();
    render(<PublicBody shelf={shelf} />);
    expect(screen.queryByRole("link", { name: "Methodology" })).toBeNull();
  });
});

describe("Account", () => {
  it("links Methodology by the heading and puts Appearance before sign-in methods", () => {
    render(<Account />);
    const heading = screen.getByRole("heading", { level: 1, name: "Account" });
    const method = screen.getByRole("link", { name: "Methodology" });
    expect(method.getAttribute("href")).toBe("/methodology");
    expect(heading.closest("header")!.contains(method)).toBe(true);
    // One Methodology link: the privacy sentence no longer carries it.
    expect(screen.getAllByRole("link").filter((a) => a.getAttribute("href") === "/methodology")).toHaveLength(1);

    const sections = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(sections).toEqual(["Appearance", "Sign-in methods", "Connections", "Keyboard shortcuts", "Privacy and data"]);
    const appearance = screen.getByRole("heading", { name: "Appearance" }).closest("section")!;
    expect(within(appearance).getAllByRole("radio").map((r) => r.closest("label")!.textContent)).toEqual(["System", "Light", "Dark"]);
  });

  it("keeps the existing account controls and legal links", () => {
    render(<Account />);
    expect(screen.getByText("reader", { selector: ".account-user" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a passkey" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove passkey" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sync now" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Connect Trakt" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete my SwipeSort data" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "privacy notes" }).getAttribute("href")).toBe("/privacy");
    expect(screen.getByRole("link", { name: "copyright and takedown policy" }).getAttribute("href")).toBe("/copyright");
  });
});
