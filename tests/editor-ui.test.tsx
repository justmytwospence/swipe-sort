// @vitest-environment jsdom
// New pile and Edit pile across units: the type picker and its URL, unit-specific copy and rule fields,
// Connect before drafting, no book-only controls outside book piles, and saved series choices.
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMe, reloadLibrary, type Me } from "@/client/library";
import { setStoreAccount } from "@/client/store";
import { defaultConfig, type Book, type Clause, type RuleGroup, type ShelfConfig, type Unit } from "@/domain/types";
import type { ShelfPayload } from "@/server/shelves";
import { clauseLabel, Rules } from "@/ui/Rules";
import { ShelfEditor } from "@/ui/ShelfEditor";
import { NATIVE_COMMAND_EVENT } from "@/ui/useNativeControls";
import { FakeServer, installDomPolyfills, makeMediaItems, makePayload } from "./ui-support";

const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nav.push, replace: nav.replace, back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => window.location.pathname,
}));
vi.mock("@/ui/Shell", () => ({ Shell: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 64, size: 64, end: (index + 1) * 64 })),
    getTotalSize: () => count * 64,
    measure: () => {},
    options: { scrollMargin: 0 },
  }),
}));

installDomPolyfills();

// ------------------------------------------------------------------ fixtures

const ACCOUNT = "00000000-0000-4000-8000-0000000000ed";
type State = "connected" | "none";

function meWith(hardcover: State, trakt: State, opts: { traktAvailable?: boolean; recentAuth?: boolean } = {}): Me {
  const c = (state: State, available = true) => ({ available, state, connected: state === "connected", username: state === "connected" ? "tester" : null, lastSyncedAt: state === "connected" ? new Date(0).toISOString() : null });
  return {
    account: { id: ACCOUNT, username: "tester", grantLost: false, lastSyncedAt: null, libraryRevision: 1, recentAuth: opts.recentAuth ?? true },
    connections: { hardcover: c(hardcover), trakt: c(trakt, opts.traktAvailable ?? true) },
    passkeys: [],
    publishing: false,
  };
}

function book(id: number, title: string, series: Book["series"] = []): Book {
  return {
    id,
    userBookId: id,
    title,
    slug: null,
    authors: [`Author ${id}`],
    pages: 300,
    releaseYear: 2000,
    category: 1,
    form: "novel",
    formSource: "hardcover",
    classification: "fiction",
    classificationSource: "hardcover",
    genres: [],
    tags: [],
    series,
    image: null,
    status: 3,
    rating: 4,
    dateAdded: null,
    firstRead: null,
    lastRead: null,
    readCount: 1,
    privacy: 1,
    lists: [],
    labels: [],
    removed: false,
  };
}

const SAGA_A = { id: 10, name: "Saga A", position: 1, featured: true };
const SAGA_B = { id: 20, name: "Saga B", position: 2, featured: false };
const BOOKS = [book(1, "In both sagas", [SAGA_A, { ...SAGA_B, position: 1 }]), book(2, "Saga B two", [SAGA_B]), book(3, "Saga A two", [{ ...SAGA_A, position: 2 }])];

type Sent = { method: string; url: string; body: unknown };
let sent: Sent[];
let me: Me;
let payloads: Record<string, ShelfPayload>;
/** The answer to POST /api/account/link/:provider. */
let linkAnswer: { status: number; body: unknown };

function stubServer() {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost");
    const method = init?.method ?? "GET";
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (method !== "GET") sent.push({ method, url: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url.pathname === "/api/me") return json(200, me);
    if (url.pathname === "/api/library") {
      const unit = url.searchParams.get("unit");
      if (!unit) return json(200, { books: BOOKS, next: null, lists: [], revision: 1, lastSyncedAt: null });
      return json(200, { items: makeMediaItems(unit as Exclude<Unit, "book">), next: null, unit, importId: url.searchParams.get("importId"), revision: 1 });
    }
    if (url.pathname === "/api/shelves" && method === "GET") return json(200, { shelves: [] });
    if (url.pathname === "/api/shelves" && method === "POST") return json(201, { id: "33333333-3333-4333-8333-333333333333" });
    const one = /^\/api\/shelves\/([^/]+)$/.exec(url.pathname);
    if (one && method === "GET") return payloads[one[1]] ? json(200, payloads[one[1]]) : json(404, { error: "not_found" });
    if (one && method === "PATCH") return json(200, { revision: 2 });
    if (url.pathname.startsWith("/api/account/link/")) return json(linkAnswer.status, linkAnswer.body);
    return json(404, { error: "not_found" });
  });
}

async function signIn(hardcover: State, trakt: State, opts: Parameters<typeof meWith>[2] = {}) {
  me = meWith(hardcover, trakt, opts);
  await act(async () => {
    await loadMe(true);
    await reloadLibrary();
  });
}

function at(url: string) {
  window.history.replaceState(null, "", url);
}

beforeEach(() => {
  sent = [];
  payloads = {};
  linkAnswer = { status: 200, body: { url: "https://trakt.example/oauth/authorize?x=1" } };
  stubServer();
  setStoreAccount(ACCOUNT);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  nav.push.mockReset();
  at("/");
});

const question = () => (screen.getByRole("textbox", { name: "Question" }) as HTMLInputElement).value;
const typeGroup = () => screen.getByRole("group", { name: "Pile type" });
const fieldOptions = () => [...(screen.getAllByLabelText("Field")[0] as HTMLSelectElement).options].map((o) => o.textContent);
const patched = () => sent.find((s) => s.method === "PATCH")?.body as { config: ShelfConfig } | undefined;

// ------------------------------------------------------------------ editing

describe("Edit pile", () => {
  it("keeps a saved multi-series choice through editing, with no series chooser", async () => {
    await signIn("connected", "none");
    const config = defaultConfig({ rule: { kind: "group", mode: "all", children: [{ field: "status", op: "in", values: [3] }] }, grouping: { series: "group", seriesOverrides: {}, seriesChoice: { "1": 20 }, custom: [] } });
    payloads.p1 = { ...makePayload(), shelf: { ...makePayload().shelf, id: "p1", name: "Sagas", config } };
    render(<ShelfEditor mode="edit" shelfId="p1" />);
    await screen.findByRole("heading", { name: "Edit pile" });
    // Book 1 counts towards its chosen series (Saga B), so Saga B has two books and Saga A only one.
    await waitFor(() => expect(screen.getByText("Saga B")).toBeTruthy());
    expect(screen.queryByText("Saga A")).toBeNull();
    expect(screen.queryByText(/several series/i)).toBeNull();
    fireEvent.change(screen.getByLabelText("Pile name"), { target: { value: "Sagas, renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(patched()).toBeTruthy());
    expect(patched()!.config.grouping.seriesChoice).toEqual({ "1": 20 });
    expect("unit" in patched()!.config).toBe(false); // a book pile saved before SwipeSort stays unit-less
  });

  it("a movie pile shows no book-only controls and saves as a movie pile", async () => {
    await signIn("connected", "connected");
    payloads.m1 = { ...makePayload({ unit: "movie" }), shelf: { ...makePayload({ unit: "movie" }).shelf, id: "m1", name: "Films" } };
    const { container } = render(<ShelfEditor mode="edit" shelfId="m1" />);
    await screen.findByRole("heading", { name: "Edit pile" });
    await waitFor(() => expect(screen.getByText(/movies · 6 competitors/)).toBeTruthy());
    expect(screen.getByText("Movies", { selector: ".ed-type-label" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Grouping" })).toBeNull();
    expect(screen.queryByText(/unknown form or type/)).toBeNull();
    expect(container.textContent).not.toMatch(/Hardcover|\bbooks?\b/i);
    expect(screen.getByLabelText("Add a movie from your library")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(patched()).toBeTruthy());
    expect(patched()!.config.unit).toBe("movie");
    expect((patched() as unknown as { name: string }).name).toBe("Films");
  });

  it("an imported pile has no rules or presets and keeps its import", async () => {
    await signIn("none", "none");
    const base = makePayload({ unit: "item" });
    payloads.i1 = { ...base, shelf: { ...base.shelf, id: "i1", name: "Albums" } };
    const { container } = render(<ShelfEditor mode="edit" shelfId="i1" />);
    await screen.findByRole("heading", { name: "Edit pile" });
    expect(screen.getByText("Imported list", { selector: ".ed-type-label" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Rules" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Presets" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Grouping" })).toBeNull();
    expect(screen.getByLabelText("Add an item from your library")).toBeTruthy();
    expect(container.textContent).not.toMatch(/Hardcover|Trakt|\bbooks?\b/i);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(patched()).toBeTruthy());
    expect(patched()!.config).toMatchObject({ unit: "item", importId: base.shelf.config.importId });
  });
});

// ------------------------------------------------------------------ new pile

describe("New pile", () => {
  it("changing the type changes the copy, the rule fields and the URL", async () => {
    await signIn("connected", "connected");
    at("/new");
    render(<ShelfEditor mode="create" />);
    await screen.findByRole("heading", { name: "New pile" });
    expect(question()).toBe("Which book did you like more?");
    expect(within(typeGroup()).getByRole("button", { name: "Books" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("heading", { name: "Grouping" })).toBeTruthy();

    fireEvent.click(within(typeGroup()).getByRole("button", { name: "Movies" }));
    expect(window.location.search).toBe("?type=movie");
    expect(question()).toBe("Which movie did you like more?");
    expect(screen.queryByRole("heading", { name: "Grouping" })).toBeNull();
    expect(screen.getByText("Use my Trakt ratings")).toBeTruthy();
    expect(within(screen.getByRole("group", { name: "Rule presets" })).getAllByRole("button").map((b) => b.textContent)).toEqual(["All", "Watched", "Watchlist", "Rated"]);
    await waitFor(() => expect(screen.getByText(/movies · 6 competitors/)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Add condition" }));
    expect(fieldOptions()).toEqual(["Genre", "Release year", "Your rating", "Watch status", "Times watched", "First watched", "Last watched"]);

    fireEvent.click(within(typeGroup()).getByRole("button", { name: "TV" }));
    expect(window.location.search).toBe("?type=show");
    expect(question()).toBe("Which show did you like more?");
    const compare = screen.getByRole("group", { name: "Compare" });
    expect(within(compare).getByRole("button", { name: "Shows" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(screen.getByRole("group", { name: "Rule presets" })).getByRole("button", { name: "In progress" })).toBeTruthy();

    fireEvent.click(within(compare).getByRole("button", { name: "Episodes" }));
    expect(window.location.search).toBe("?type=episode");
    expect(question()).toBe("Which episode did you like more?");
    fireEvent.click(screen.getByRole("button", { name: "Add condition" }));
    expect(fieldOptions()).toContain("Season number");
    expect(fieldOptions()).toContain("Show");
    expect(fieldOptions()).not.toContain("Form");

    fireEvent.click(within(typeGroup()).getByRole("button", { name: "Import file" }));
    expect(window.location.search).toBe("?type=item");
    expect(screen.getByRole("button", { name: "Choose a file" })).toBeTruthy();
  });

  it("creates a movie pile with its unit and the watch rule it shows", async () => {
    await signIn("connected", "connected");
    at("/new?type=movie");
    render(<ShelfEditor mode="create" />);
    await screen.findByRole("heading", { name: "New pile" });
    fireEvent.click(within(screen.getByRole("group", { name: "Rule presets" })).getByRole("button", { name: "Watched" }));
    fireEvent.change(screen.getByLabelText("Pile name"), { target: { value: "Seen it" } });
    fireEvent.click(screen.getByRole("button", { name: "Create pile" }));
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith("/s/33333333-3333-4333-8333-333333333333"));
    const body = sent.find((s) => s.method === "POST" && s.url === "/api/shelves")!.body as { question: string; config: ShelfConfig };
    expect(body.question).toBe("Which movie did you like more?");
    expect(body.config.unit).toBe("movie");
    expect(body.config.rule).toEqual({ kind: "group", mode: "all", children: [{ field: "watchStatus", op: "any", values: ["watched"] }] });
  });

  it("?template= stays books, and a Trakt-only account starts on movies", async () => {
    await signIn("connected", "connected");
    at("/new?template=fiction");
    render(<ShelfEditor mode="create" templateId="fiction" />);
    await screen.findByRole("heading", { name: "New pile" });
    expect((screen.getByRole("textbox", { name: "Pile name" }) as HTMLInputElement).value).toBe("");
    expect((screen.getByRole("textbox", { name: "Pile name" }) as HTMLInputElement).placeholder).toBe("Fiction Books");
    expect(within(typeGroup()).getByRole("button", { name: "Books" }).getAttribute("aria-pressed")).toBe("true");
    cleanup();
    await signIn("none", "connected");
    at("/new");
    render(<ShelfEditor mode="create" />);
    await screen.findByRole("heading", { name: "New pile" });
    expect(within(typeGroup()).getByRole("button", { name: "Movies" }).getAttribute("aria-pressed")).toBe("true");
    expect(question()).toBe("Which movie did you like more?");
  });

  it("uses live suggestions, preserves a custom name across types and saves a blank override", async () => {
    await signIn("connected", "connected");
    at("/new?template=fiction");
    render(<ShelfEditor mode="create" templateId="fiction" />);
    const input = screen.getByLabelText("Pile name") as HTMLInputElement;
    expect(input.placeholder).toBe("Fiction Books");
    fireEvent.change(input, { target: { value: "Fiction Books" } });
    fireEvent.click(within(typeGroup()).getByRole("button", { name: "Movies" }));
    const movieName = screen.getByLabelText("Pile name") as HTMLInputElement;
    expect(movieName.value).toBe("Fiction Books");
    fireEvent.click(within(screen.getByRole("group", { name: "Rule presets" })).getByRole("button", { name: "Watched" }));
    expect(movieName.placeholder).toBe("Watched Movies");
    fireEvent.change(movieName, { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Create pile" }));
    await waitFor(() => expect(nav.push).toHaveBeenCalled());
    expect((sent.find((s) => s.method === "POST" && s.url === "/api/shelves")!.body as { name: string }).name).toBe("Watched Movies");
  });

  it("uses the copied title until its rules change", async () => {
    await signIn("connected", "connected");
    const base = makePayload();
    payloads.p1 = { ...base, shelf: { ...base.shelf, id: "p1", name: "My original" } };
    at("/new?from=p1");
    render(<ShelfEditor mode="create" />);
    const input = await screen.findByLabelText("Pile name") as HTMLInputElement;
    await waitFor(() => expect(input.placeholder).toBe("My original"));
    expect(input.value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Add condition" }));
    expect(input.placeholder).not.toBe("My original");
  });

  it("asks to connect an unconnected service before drafting, and offers a file instead", async () => {
    await signIn("connected", "none");
    at("/new?type=movie");
    vi.spyOn(console, "error").mockImplementation(() => {}); // jsdom can't navigate to the provider
    render(<ShelfEditor mode="create" />);
    await screen.findByRole("heading", { name: "Connect Trakt first" });
    expect(screen.queryByRole("textbox", { name: "Question" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Connect Trakt" }));
    await waitFor(() => expect(sent.some((s) => s.method === "POST" && s.url === "/api/account/link/trakt")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Import a file instead" }));
    expect(screen.getByRole("button", { name: "Choose a file" })).toBeTruthy();
    cleanup();
    await signIn("none", "connected");
    at("/new?type=book");
    render(<ShelfEditor mode="create" />);
    await screen.findByRole("heading", { name: "Connect Hardcover first" });
  });
});

describe("New pile: connecting Trakt", () => {
  const linked = () => sent.filter((x) => x.method === "POST" && x.url === "/api/account/link/trakt");

  it("Movies and every TV unit link to Trakt setup when this server hasn't configured it, and keep the file import", async () => {
    await signIn("connected", "none", { traktAvailable: false });
    for (const type of ["movie", "show", "season", "episode"]) {
      at(`/new?type=${type}`);
      render(<ShelfEditor mode="create" />);
      await screen.findByRole("heading", { name: "Connect Trakt first" });
      expect(screen.getByText(/Trakt is not configured on this server/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Connect Trakt" })).toBeNull();
      expect(screen.getByRole("link", { name: "Trakt setup" }).getAttribute("href")).toBe("/account#connection-trakt");
      expect(screen.getByRole("button", { name: "Import a file instead" })).toBeTruthy();
      cleanup();
    }
    at("/new?type=movie");
    render(<ShelfEditor mode="create" />);
    fireEvent.click(await screen.findByRole("button", { name: "Import a file instead" }));
    expect(screen.getByRole("button", { name: "Choose a file" })).toBeTruthy();
    expect(linked()).toHaveLength(0);
  });

  it("a configured, never-linked Trakt connects directly from Movies and from TV", async () => {
    await signIn("connected", "none");
    vi.spyOn(console, "error").mockImplementation(() => {}); // jsdom can't navigate to the provider
    for (const type of ["movie", "season"]) {
      at(`/new?type=${type}`);
      render(<ShelfEditor mode="create" />);
      fireEvent.click(await screen.findByRole("button", { name: "Connect Trakt" }));
      cleanup();
    }
    await waitFor(() => expect(linked()).toHaveLength(2));
    expect(linked()[0].body).toEqual({});
  });

  it("a server reauth answer, or a stale sign-in, sends the user to verify on the Trakt row", async () => {
    await signIn("connected", "none");
    linkAnswer = { status: 403, body: { error: "reauth", message: "For your safety, sign in again before changing how you sign in." } };
    at("/new?type=movie");
    render(<ShelfEditor mode="create" />);
    fireEvent.click(await screen.findByRole("button", { name: "Connect Trakt" }));
    const verify = await screen.findByRole("link", { name: "Verify your sign-in to connect Trakt" });
    expect(verify.getAttribute("href")).toBe("/account#connection-trakt");
    expect(screen.queryByRole("button", { name: "Connect Trakt" })).toBeNull();
    expect(screen.getByRole("button", { name: "Import a file instead" })).toBeTruthy();
    cleanup();

    await signIn("connected", "none", { recentAuth: false });
    sent = [];
    at("/new?type=show");
    render(<ShelfEditor mode="create" />);
    expect((await screen.findByRole("link", { name: "Verify your sign-in to connect Trakt" })).getAttribute("href")).toBe("/account#connection-trakt");
    expect(screen.queryByRole("button", { name: "Connect Trakt" })).toBeNull();
    expect(linked()).toHaveLength(0);
  });

  it("a disconnected Trakt library still opens for editing", async () => {
    me = { ...meWith("connected", "connected"), connections: { ...meWith("connected", "connected").connections, trakt: { available: true, state: "disconnected", connected: false, username: "tester", lastSyncedAt: new Date(0).toISOString() } } };
    await act(async () => {
      await loadMe(true);
    });
    payloads.m2 = { ...makePayload({ unit: "movie" }), shelf: { ...makePayload({ unit: "movie" }).shelf, id: "m2", name: "Kept films" } };
    render(<ShelfEditor mode="edit" shelfId="m2" />);
    await screen.findByRole("heading", { name: "Edit pile" });
    expect(screen.queryByRole("heading", { name: "Connect Trakt first" })).toBeNull();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeTruthy();
  });
});

// ------------------------------------------------------------------ rules

describe("Rules per unit", () => {
  const every: Clause[] = [
    { field: "form", op: "in", values: ["novel"] },
    { field: "classification", op: "in", values: ["fiction"] },
    { field: "genre", op: "any", values: ["Drama"] },
    { field: "tag", op: "all", values: ["x"] },
    { field: "label", op: "none", values: ["y"] },
    { field: "author", op: "any", values: ["A"] },
    { field: "series", op: "in", values: [1] },
    { field: "list", op: "notIn", values: [2] },
    { field: "status", op: "in", values: [3] },
    { field: "showId", op: "in", values: [7] },
    { field: "watchStatus", op: "none", values: ["watchlist", "inProgress"] },
    { field: "seriesShape", op: "inSeries" },
    { field: "pages", op: "range", min: 1, max: 2 },
    { field: "releaseYear", op: "unknown" },
    { field: "readCount", op: "range", min: 1 },
    { field: "rating", op: "range", max: 9 },
    { field: "playCount", op: "range", min: 2 },
    { field: "seasonNumber", op: "range", min: 1, max: 1 },
    { field: "lastRead", op: "range", from: "2020-01-01" },
    { field: "dateAdded", op: "unknown" },
    { field: "firstWatched", op: "range", to: "2021-01-01" },
    { field: "lastWatched", op: "unknown" },
  ];

  it("labels every clause field, including the watch fields", () => {
    const lk = { series: new Map(), lists: new Map(), shows: new Map([[7, "The Wire"]]) };
    const labels = every.map((c) => clauseLabel(c, lk));
    expect(labels).toHaveLength(every.length);
    expect(labels).toContain("Show is The Wire");
    expect(labels).toContain("Watch status is none of On watchlist, In progress");
    expect(labels).toContain("Times watched from 2");
    expect(labels).toContain("Season number between 1 and 1");
    expect(labels).toContain("Last watched is unknown");
  });

  it("offers only the unit's fields and statuses, and still shows a saved clause it doesn't offer", () => {
    const rule: RuleGroup = { kind: "group", mode: "all", children: [{ field: "watchStatus", op: "any", values: ["watched"] }, { field: "form", op: "in", values: ["novel"] }] };
    render(<Rules value={rule} onChange={vi.fn()} books={[]} lists={[]} unit="movie" items={makeMediaItems("movie")} />);
    const statuses = within(screen.getByRole("group", { name: "Watch status" })).getAllByRole("button").map((b) => b.textContent);
    expect(statuses).toEqual(["Watched", "Unwatched", "On watchlist", "Rated"]);
    expect(fieldOptions()).not.toContain("Form");
    expect([...(screen.getAllByLabelText("Field")[1] as HTMLSelectElement).options].map((o) => o.textContent)).toContain("Form");
    expect(screen.getAllByRole("combobox", { name: "How the conditions combine" })[0].textContent).toMatch(/Movies matching all of/);
  });
});

// ------------------------------------------------------------------ workspace sharing

describe("Sharing in the workspace", () => {
  async function open(unit: Unit) {
    const { ShelfPage } = await import("@/ui/Shelf");
    vi.stubGlobal("fetch", new FakeServer(unit).fetch);
    // A fresh pile id per unit: pile stores are cached by id.
    const id = `ws-${unit}`;
    at(`/s/${id}`);
    render(<ShelfPage id={id} />);
    await screen.findByRole("navigation", { name: "Pile views" });
  }

  it("every pile type offers Share, in the palette too", async () => {
    for (const unit of ["book", "movie", "season", "item"] as const) {
      await open(unit);
      expect(screen.getByRole("button", { name: "Share" })).toBeTruthy();
      fireEvent.keyDown(window, { key: "k", metaKey: true });
      const palette = await screen.findByRole("dialog", { name: "Command palette" });
      expect(within(palette).getByText("Share…")).toBeTruthy();
      expect(within(palette).getByText("Edit pile")).toBeTruthy();
      cleanup();
    }
  });
});

// ------------------------------------------------------------------ choosing by hand

describe("Choosing by hand", () => {
  beforeEach(() => void vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600));

  const grid = () => screen.getByRole("region", { name: /^Choose / });
  const cards = () => within(grid().querySelector<HTMLElement>(".wall")!);
  const on = () => cards().queryAllByRole("button", { pressed: true }).map((b) => b.getAttribute("aria-label"));
  const how = async (name: string) => {
    const b = within(await screen.findByRole("group", { name: "How to choose" })).getByRole("button", { name });
    await waitFor(() => expect((b as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(b);
  };
  const tap = (...names: RegExp[]) => names.forEach((name) => fireEvent.click(cards().getByRole("button", { name })));
  const created = () => (sent.find((s) => s.method === "POST" && s.url === "/api/shelves")?.body ?? null) as { name: string; config: ShelfConfig } | null;
  const save = (name = "Create pile") => fireEvent.click(screen.getByRole("button", { name }));
  const stored = (config: Partial<ShelfConfig>) => {
    payloads.p1 = { ...makePayload(), shelf: { ...makePayload().shelf, id: "p1", name: "Mine", config: defaultConfig(config) } };
  };

  it("puts the covers on the page, starts empty and saves exactly the picks", async () => {
    await signIn("connected", "none");
    at("/new?template=fiction");
    render(<ShelfEditor mode="create" templateId="fiction" />);
    await how("By hand");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(on()).toEqual([]);
    for (const gone of ["Rules", "Presets", "Manual adjustments"]) expect(screen.queryByRole("heading", { name: gone })).toBeNull();
    expect((screen.getByLabelText("Pile name") as HTMLInputElement).placeholder).toBe("Books");
    save();
    expect(within(grid()).getByRole("alert").textContent).toBe("Choose at least two items to compare.");
    expect(sent).toHaveLength(0);
    tap(/^Saga B two/, /^In both sagas/);
    expect(await screen.findByText(/books · 2 competitors/)).toBeTruthy();
    save();
    await waitFor(() => expect(created()).toBeTruthy());
    expect(created()!.config).toMatchObject({ membership: { mode: "frozen", bookIds: [2, 1] }, include: [], omit: [] });
  });

  it("goes back to the rules as they were, and to the picks again", async () => {
    await signIn("connected", "connected");
    at("/new?type=movie");
    render(<ShelfEditor mode="create" />);
    await screen.findByText(/movies · 6 competitors/);
    const names = makeMediaItems("movie").map((m) => m.title);
    // Leave one out first: that comes back too.
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${names[5]}.*Press to omit`) }));
    await how("By hand");
    tap(new RegExp(`^${names[0]}`), new RegExp(`^${names[5]}`));
    expect(await screen.findByText(/movies · 2 competitors/)).toBeTruthy();
    await how("By rules");
    expect(await screen.findByText(/movies · 5 competitors/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Rules" })).toBeTruthy();
    await how("By hand");
    expect(on()).toHaveLength(2);
    await how("By rules");
    save();
    await waitFor(() => expect(created()).toBeTruthy());
    expect(created()!.config).toMatchObject({ unit: "movie", membership: { mode: "live" }, omit: [6] });
  });

  it("edits a pile from its members, keeping one the library no longer has", async () => {
    await signIn("connected", "none");
    stored({ membership: { mode: "frozen", bookIds: [1, 2, 99] }, omit: [2] });
    render(<ShelfEditor mode="edit" shelfId="p1" />);
    await how("By hand");
    expect(on()).toEqual([expect.stringMatching(/^In both sagas/)]);
    fireEvent.click(within(grid()).getByRole("button", { name: "Clear" }));
    tap(/^In both sagas/, /^Saga A two/);
    save("Save changes");
    await waitFor(() => expect(patched()).toBeTruthy());
    expect(patched()!.config).toMatchObject({ membership: { mode: "frozen", bookIds: [99, 1, 3] }, include: [], omit: [] });
  });

  it("carries on from a Library selection", async () => {
    await signIn("connected", "none");
    at("/new?template=blank&include=1");
    sessionStorage.setItem("bs_new_include", "[1,3]");
    render(<ShelfEditor mode="create" templateId="blank" />);
    expect(await screen.findByRole("button", { name: "2 selected" })).toBeTruthy();
    tap(/^Saga B two/);
    save();
    await waitFor(() => expect(created()).toBeTruthy());
    expect(created()!.config.membership).toEqual({ mode: "frozen", bookIds: [1, 3, 2] });
  });

  it("won't save picks that group into a single competitor", async () => {
    await signIn("connected", "none");
    stored({ rule: { kind: "group", mode: "all", children: [] }, grouping: { series: "group", seriesOverrides: {}, seriesChoice: {}, custom: [] } });
    render(<ShelfEditor mode="edit" shelfId="p1" />);
    await how("By hand");
    tap(/^Saga B two/);
    expect(await screen.findByText(/books · 1 competitor$/)).toBeTruthy();
    save("Save changes");
    expect(screen.getByText("Choose at least two items to compare.")).toBeTruthy();
    expect(patched()).toBeUndefined();
  });

  it("keeps an imported pile to its own file", async () => {
    await signIn("none", "none");
    const base = makePayload({ unit: "item" });
    payloads.i1 = { ...base, shelf: { ...base.shelf, id: "i1" } };
    render(<ShelfEditor mode="edit" shelfId="i1" />);
    await how("By hand");
    fireEvent.click(within(grid()).getByRole("button", { name: "Clear" }));
    tap(...makeMediaItems("item").slice(0, 2).map((m) => new RegExp(`^${m.title}`)));
    expect(screen.getByRole("button", { name: "Whole file" })).toBeTruthy();
    save("Save changes");
    await waitFor(() => expect(patched()).toBeTruthy());
    expect(patched()!.config).toMatchObject({ unit: "item", importId: base.shelf.config.importId, membership: { mode: "frozen", bookIds: [1, 2] } });
  });

  it("shows the options, and the field with a problem, when the pane has room for one", async () => {
    await signIn("connected", "none");
    at("/new");
    const { container } = render(<ShelfEditor mode="create" />);
    await how("By hand");
    const shown = () => container.querySelector(".ed-page")!.getAttribute("data-by-hand");
    expect(shown()).toBe("items");
    tap(/^Saga B two/, /^Saga A two/);
    fireEvent.change(screen.getByRole("textbox", { name: "Question" }), { target: { value: "" } });
    save();
    expect(shown()).toBe("options");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Question" })));
    fireEvent.click(screen.getByRole("button", { name: "Options" }));
    expect(shown()).toBe("items");
    expect(on()).toHaveLength(2);
  });

  it("groups books on the same covers, without a dialog", async () => {
    await signIn("connected", "none");
    at("/new");
    render(<ShelfEditor mode="create" />);
    await how("By hand");
    tap(/^In both/, /^Saga B two/, /^Saga A two/);
    fireEvent.click(await screen.findByRole("button", { name: "Select books to group" }));
    expect(on()).toEqual([]);
    tap(/^Saga B two/, /^Saga A two/);
    fireEvent.click(within(grid()).getByRole("button", { name: "Name the group" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.change(screen.getByLabelText("Group name"), { target: { value: "Twos" } });
    fireEvent.click(screen.getByRole("button", { name: "Group 2" }));
    expect(on()).toHaveLength(3);
    save();
    await waitFor(() => expect(created()?.config.grouping.custom).toMatchObject([{ name: "Twos", bookIds: [2, 3] }]));
  });

  it("tells the app there is nothing to preview, and its Save saves the picks", async () => {
    let message: { id?: string; revision?: number; state?: { modal: boolean; preview: boolean; count: number } } = {};
    Object.assign(window, { webkit: { messageHandlers: { swipesort: { postMessage: (m: { type: string }) => (m.type === "nativeControls" ? ((message = m as typeof message), true) : null) } } } });
    try {
      await signIn("connected", "none");
      at("/new");
      render(<ShelfEditor mode="create" />);
      await waitFor(() => expect(message.state?.preview).toBe(true));
      await how("By hand");
      tap(/^Saga B two/, /^Saga A two/);
      await waitFor(() => expect(message.state).toMatchObject({ preview: false, modal: false, count: 2 }));
      await act(async () => {});
      await act(async () => void window.dispatchEvent(new CustomEvent(NATIVE_COMMAND_EVENT, { detail: { id: message.id, revision: message.revision, sequence: 1, command: "save" } })));
      await waitFor(() => expect(created()?.config.membership).toEqual({ mode: "frozen", bookIds: [2, 3] }));
    } finally {
      Reflect.deleteProperty(window, "webkit");
    }
  });
});
