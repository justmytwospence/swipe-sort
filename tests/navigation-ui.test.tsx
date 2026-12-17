// @vitest-environment jsdom
// Methodology is a direct destination: the rail, the mobile tab bar and Account link to it, the
// immersive comparison screens stay navigation-free, and Account keeps its existing controls with
// Appearance first. Connections are always visible: both services on Account in every state, and a
// direct way from Library to a missing or lost service's row.
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection, ConnectionState, Me } from "@/client/library";
import type { PublicShelf as PublicShelfData } from "@/domain/types";
import { Account } from "@/ui/Account";
import { Library } from "@/ui/Library";
import { PublicBody, PublicShelf } from "@/ui/PublicShelf";
import { Shell } from "@/ui/Shell";
import { installDomPolyfills } from "./ui-support";

const nav = vi.hoisted(() => ({ path: "/" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.path,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));

type ConnSpec = { state: ConnectionState; available?: boolean };
const conn = ({ state, available = true }: ConnSpec): Connection => ({
  available,
  state,
  connected: state === "connected" || state === "reconnect",
  username: state === "none" ? null : "reader",
  lastSyncedAt: state === "none" ? null : new Date(0).toISOString(),
});
function meWith(hardcover: ConnSpec, trakt: ConnSpec, recentAuth = true): Me {
  return {
    account: { id: "00000000-0000-4000-8000-0000000000ab", username: "reader", grantLost: false, lastSyncedAt: null, libraryRevision: 1, recentAuth },
    connections: { hardcover: conn(hardcover), trakt: conn(trakt) },
    passkeys: [{ id: "pk1", createdAt: new Date(0).toISOString(), lastUsedAt: null }],
    publishing: false,
  };
}
const defaultMe = () => meWith({ state: "connected" }, { state: "none" });
let me: Me = defaultMe();

type Driver = { status: { run: { id: string; phase: string; fetched: number; retry_at: null; error: null } | null; done: boolean; lastSyncedAt: null } | null; running: boolean; error: string | null; start: ReturnType<typeof vi.fn>; resume: ReturnType<typeof vi.fn> };
const driver = (): Driver => ({ status: null, running: false, error: null, start: vi.fn(), resume: vi.fn() });
let sync = driver();
let traktSync = driver();
let shelves: { id: string; name: string }[] = [{ id: "p1", name: "Best sci-fi" }];
let bookCount = 3;

vi.mock("@/client/library", () => ({
  useMe: () => me,
  useSync: () => sync,
  useAutoSync: () => {},
  reloadLibrary: () => Promise.resolve(),
  reloadMedia: () => Promise.resolve(),
  loadMe: () => Promise.resolve(me),
  useLibrary: () => ({
    books: Array.from({ length: bookCount }, (_, i) => ({ id: i + 1, title: `Book ${i + 1}`, authors: [], genres: [], status: 3, form: "novel", classification: "fiction", removed: false, image: null })),
    lists: [],
    revision: 1,
    lastSyncedAt: null,
    loaded: true,
    error: null,
  }),
  useMediaLibrary: () => ({ items: [], revision: 1, loaded: true, error: null }),
}));
vi.mock("@/client/trakt", () => ({ useTraktSync: () => traktSync, useTraktAutoSync: () => {} }));
vi.mock("@/client/shelves", () => ({
  useShelves: () => ({ shelves, error: null, reload: () => Promise.resolve() }),
  reloadShelves: () => Promise.resolve(),
}));

installDomPolyfills();

beforeEach(() => {
  nav.path = "/";
  me = defaultMe();
  sync = driver();
  traktSync = driver();
  shelves = [{ id: "p1", name: "Best sci-fi" }];
  bookCount = 3;
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("offline"))));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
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

describe("Account connections", () => {
  const row = (p: "hardcover" | "trakt") => document.getElementById(`connection-${p}`)!;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  it("always shows both services in Connections, with direct anchors and descriptive labels", () => {
    render(<Account />);
    const section = document.getElementById("connections")!;
    expect(section.tagName).toBe("SECTION");
    expect(within(section).getByRole("heading", { level: 2, name: "Connections" })).toBeTruthy();
    expect(section.contains(row("hardcover")) && section.contains(row("trakt"))).toBe(true);
    expect(within(row("hardcover")).getByRole("heading", { level: 3 }).textContent).toBe("Hardcover · Books");
    expect(within(row("trakt")).getByRole("heading", { level: 3 }).textContent).toBe("Trakt · Movies and TV");
    expect(within(section).getByRole("group", { name: "Trakt · Movies and TV" })).toBe(row("trakt"));
    expect(screen.getByText("SwipeSort uses Trakt but is not endorsed or certified by Trakt.")).toBeTruthy();
  });

  it("shows Trakt as not configured, with operator setup and no dead button", () => {
    me = meWith({ state: "connected" }, { state: "none", available: false });
    render(<Account />);
    const trakt = row("trakt");
    expect(within(trakt).getByText("Not configured on this server")).toBeTruthy();
    expect(within(trakt).queryAllByRole("button")).toHaveLength(0);
    const setup = trakt.querySelector("details")!;
    expect(setup.querySelector("summary")!.textContent).toBe("Trakt setup");
    expect(setup.textContent).toMatch(/TRAKT_CLIENT_ID/);
    expect(setup.textContent).toMatch(/restart/);
    // The attribution stays.
    expect(screen.getByText("SwipeSort uses Trakt but is not endorsed or certified by Trakt.")).toBeTruthy();
  });

  it("a configured Hardcover-only account connects Trakt to this same account", async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void input;
      void init;
      return json(200, { url: "https://trakt.example/oauth/authorize?state=synthetic" });
    });
    vi.stubGlobal("fetch", fetch);
    vi.spyOn(console, "error").mockImplementation(() => {}); // jsdom can't navigate to the provider
    render(<Account />);
    const trakt = row("trakt");
    expect(within(trakt).getByText("Not connected")).toBeTruthy();
    expect(trakt.querySelector("details")).toBeNull();
    fireEvent.click(within(trakt).getByRole("button", { name: "Connect Trakt" }));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toBe("/api/account/link/trakt");
    expect(init?.method).toBe("POST");
    // No sign-out on the way.
    expect(fetch.mock.calls.some(([u]) => String(u) === "/api/logout")).toBe(false);
  });

  it("a Trakt-only account is offered Hardcover the same way", () => {
    me = meWith({ state: "none" }, { state: "connected" });
    render(<Account />);
    expect(within(row("hardcover")).getByRole("button", { name: "Connect Hardcover" })).toBeTruthy();
    expect(within(row("trakt")).getByText("Connected as reader")).toBeTruthy();
    expect(within(row("trakt")).getByRole("button", { name: "Sync now" })).toBeTruthy();
    expect(within(row("trakt")).getByRole("button", { name: "Disconnect" })).toBeTruthy();
  });

  it("syncs each connected service independently, with Trakt progress in items", () => {
    me = meWith({ state: "connected" }, { state: "connected" });
    traktSync.running = true;
    traktSync.status = { run: { id: "r1", phase: "history", fetched: 42, retry_at: null, error: null }, done: false, lastSyncedAt: null };
    sync.error = "Offline";
    render(<Account />);
    const hardcover = row("hardcover");
    const trakt = row("trakt");
    expect(within(trakt).getByText("Importing… 42 items so far")).toBeTruthy();
    expect((within(trakt).getByRole("button", { name: "Sync now" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(trakt).queryByText(/Sync stopped/)).toBeNull();
    expect(within(hardcover).getByText("Sync stopped: Offline")).toBeTruthy();
    expect(within(hardcover).getByText(/Last synced/)).toBeTruthy();
    const retry = within(hardcover).getByRole("button", { name: "Sync now" }) as HTMLButtonElement;
    expect(retry.disabled).toBe(false);
    fireEvent.click(retry);
    expect(sync.start).toHaveBeenCalledTimes(1);
    expect(traktSync.start).not.toHaveBeenCalled();
    expect(within(hardcover).getByRole("button", { name: "Disconnect" })).toBeTruthy();
    expect(within(trakt).getByRole("button", { name: "Disconnect" })).toBeTruthy();
  });

  it("a lost Trakt grant reconnects the same account; the banner points at the Account row", () => {
    me = meWith({ state: "connected" }, { state: "reconnect" });
    render(<Account />);
    const trakt = row("trakt");
    expect(within(trakt).getByText(/lost access to reader.*reconnect the same Trakt account/)).toBeTruthy();
    expect(within(trakt).getByRole("link", { name: "Reconnect Trakt" }).getAttribute("href")).toBe("/api/auth/trakt/start?return=/account");
    cleanup();
    render(
      <Shell>
        <p>page</p>
      </Shell>,
    );
    const banner = screen.getByText(/lost access to your Trakt history/).closest(".banner") as HTMLElement;
    expect(within(banner).getByRole("link", { name: "Reconnect Trakt" }).getAttribute("href")).toBe("/account#connection-trakt");
  });

  it("a disconnected Trakt offers Reconnect with a same-account reminder", () => {
    me = meWith({ state: "connected" }, { state: "disconnected" });
    render(<Account />);
    const trakt = row("trakt");
    expect(within(trakt).getByText(/reconnect the same Trakt account to resume/)).toBeTruthy();
    expect(within(trakt).getByRole("button", { name: "Reconnect Trakt" })).toBeTruthy();
    expect(within(trakt).queryByRole("button", { name: "Disconnect" })).toBeNull();
  });

  it("stale authentication asks for a fresh sign-in inline, then comes back to Connect", async () => {
    me = meWith({ state: "connected" }, { state: "none" }, false);
    vi.spyOn(console, "error").mockImplementation(() => {}); // jsdom can't follow the sign-in link
    render(<Account />);
    const trakt = row("trakt");
    expect(within(trakt).queryByRole("button", { name: "Connect Trakt" })).toBeNull();
    expect(within(trakt).getByText(/Verify your sign-in to connect Trakt\./)).toBeTruthy();
    expect(within(trakt).queryByText(/above/)).toBeNull();
    const again = within(trakt).getByRole("link", { name: "Sign in again with Hardcover" });
    expect(again.getAttribute("href")).toBe("/api/auth/start?return=/account");
    expect(within(trakt).getByRole("button", { name: /Sign in again with a passkey/ })).toBeTruthy();
    fireEvent.click(again);
    expect(sessionStorage.getItem("bs_link_next")).toBe("trakt");
    expect(screen.queryByRole("button", { name: "Sign out" })).toBeTruthy(); // still signed in, nothing else happened
    cleanup();

    // Back on Account with a fresh sign-in: the Connect action is focused and called out.
    me = meWith({ state: "connected" }, { state: "none" }, true);
    render(<Account />);
    const connect = within(row("trakt")).getByRole("button", { name: "Connect Trakt" });
    await waitFor(() => expect(document.activeElement).toBe(connect));
    expect(within(row("trakt")).getByRole("status").textContent).toMatch(/verified.*Connect Trakt/);
    expect(sessionStorage.getItem("bs_link_next")).toBeNull();
  });

  it("a server reauth answer shows the fresh sign-in inline even when the page thought it was recent", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(403, { error: "reauth", message: "For your safety, sign in again before changing how you sign in." })));
    render(<Account />);
    const trakt = row("trakt");
    fireEvent.click(within(trakt).getByRole("button", { name: "Connect Trakt" }));
    await within(trakt).findByText(/Verify your sign-in to connect Trakt\./);
    expect(within(trakt).queryByRole("button", { name: "Connect Trakt" })).toBeNull();
    expect(within(trakt).getByRole("link", { name: "Sign in again with Hardcover" })).toBeTruthy();
    expect(within(trakt).queryByRole("alert")).toBeNull();
  });

  it("a deep link brings the requested row into view and focuses it once the account loads", async () => {
    const scrolled: Element[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
      scrolled.push(this);
    });
    window.history.replaceState(null, "", "/account#connection-trakt");
    render(<Account />);
    await waitFor(() => expect(document.activeElement).toBe(row("trakt")));
    expect(scrolled).toContain(row("trakt"));
    // Its heading is part of the focused row.
    expect(row("trakt").querySelector("h3")!.textContent).toBe("Trakt · Movies and TV");
    // A later in-page link moves to the other targets.
    window.history.replaceState(null, "", "/account#connections");
    act(() => {
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(document.activeElement).toBe(document.getElementById("connections"));
  });
});

describe("Library connections", () => {
  const services = () => screen.queryByRole("group", { name: "Services" });

  it("a Hardcover-only account with one collection still gets Connect Trakt", () => {
    render(<Library />);
    expect(screen.queryByRole("group", { name: "Collection" })).toBeNull();
    expect(within(services()!).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([["Connect Trakt", "/account#connection-trakt"]]);
    // Filters stay.
    expect(screen.getByRole("group", { name: "Filters" })).toBeTruthy();
  });

  it("points at Trakt setup when the server hasn't configured Trakt", () => {
    me = meWith({ state: "connected" }, { state: "none", available: false });
    render(<Library />);
    expect(within(services()!).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([["Trakt setup", "/account#connection-trakt"]]);
  });

  it("keeps retained Movies and TV for a disconnected or lost Trakt, with Reconnect", () => {
    for (const state of ["disconnected", "reconnect"] as const) {
      me = meWith({ state: "connected" }, { state });
      render(<Library />);
      expect(within(screen.getByRole("group", { name: "Collection" })).getAllByRole("button").map((b) => b.textContent)).toEqual(["Books", "Movies", "TV"]);
      expect(within(services()!).getByRole("link", { name: "Reconnect Trakt" }).getAttribute("href")).toBe("/account#connection-trakt");
      cleanup();
    }
  });

  it("mirrors for a Trakt-only account, and shows nothing when both are connected", () => {
    me = meWith({ state: "none" }, { state: "connected" });
    bookCount = 0;
    render(<Library />);
    expect(within(services()!).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([["Connect Hardcover", "/account#connection-hardcover"]]);
    cleanup();
    me = meWith({ state: "connected" }, { state: "connected" });
    bookCount = 3;
    render(<Library />);
    expect(services()).toBeNull();
  });

  it("an empty library's Connect a service goes to Connections", () => {
    me = meWith({ state: "none" }, { state: "none" });
    bookCount = 0;
    render(<Library />);
    expect(screen.getByRole("link", { name: "Connect a service" }).getAttribute("href")).toBe("/account#connections");
  });
});
