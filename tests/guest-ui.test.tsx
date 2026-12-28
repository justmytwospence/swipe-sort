// @vitest-environment jsdom
// Ranking someone's template without an account: on a phone and on a desktop, across reloads and
// sign-ins, until it is saved as one pile.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { guestActionsValid, type GuestAction, type PileTemplate } from "@/domain/pile-template";
import { SaveGuestPage, TemplatePage } from "@/ui/Guest";
import { installDomPolyfills, PHONE, resetViewport, setViewport } from "./ui-support";

const server = vi.hoisted(() => ({ signedIn: false }));
vi.mock("@/client/passkeys", () => ({
  PasskeyError: class extends Error {},
  runPasskey: vi.fn(async () => void (server.signedIn = true)),
}));
installDomPolyfills();

const TOKEN = "t".repeat(43);
const id = (n: number) => `entry${String(n).padStart(7, "0")}`;
const template = (n = 30, over: Partial<PileTemplate> = {}): PileTemplate => ({
  title: "Best albums",
  question: "Which do you prefer?",
  instructions: "Whole albums only.",
  unit: "item",
  creator: null,
  entries: Array.from({ length: n }, (_, i) => ({ id: id(i), name: `Album ${i}`, subtitle: "", art: null })),
  ...over,
});
type Claim = { claimId: string; version: number; actions: GuestAction[]; another?: boolean };
/** What reached the server, and the piles it made: one per claim id, as the real one does. */
let claims: Claim[];
let piles: Map<string, { id: string; actions: number }>;
let withdrawn: boolean;
let offline: boolean;
/** Handle the next claim, then lose the answer. */
let dropAnswer: boolean;

beforeEach(() => {
  server.signedIn = false;
  claims = [];
  piles = new Map();
  withdrawn = offline = dropAnswer = false;
  localStorage.clear();
  window.history.replaceState(null, "", `/t/${TOKEN}`);
  let n = 0;
  vi.spyOn(crypto, "randomUUID").mockImplementation(() => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (offline) throw new TypeError("Failed to fetch");
    if (path === "/api/me") return json(401, { error: "unauthorized" });
    if (!path.startsWith(`/api/template/${TOKEN}`)) throw new Error(`unexpected request: ${path}`);
    if (withdrawn) return json(410, { error: "template_withdrawn", message: "gone" });
    if (init?.method !== "POST") return json(200, { version: 1 });
    if (!server.signedIn) return json(401, { error: "unauthorized", message: "Sign in to continue" });
    const c = JSON.parse(String(init.body)) as Claim;
    claims.push(c);
    const made = piles.get(c.claimId);
    if (made ? made.actions !== c.actions.length : piles.size && !c.another) return json(409, { error: "already_saved", message: "saved", pile: (made ?? [...piles.values()][0]).id });
    if (!made) piles.set(c.claimId, { id: `pile-${piles.size + 1}`, actions: c.actions.length });
    if (dropAnswer) {
      dropAnswer = false;
      throw new TypeError("Failed to fetch");
    }
    return json(made ? 200 : 201, { id: piles.get(c.claimId)!.id });
  });
});
afterEach(() => {
  resetViewport();
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const available = { hardcover: true, trakt: true };
const visit = (o: { template?: PileTemplate; version?: number; saved?: string } = {}) => {
  cleanup();
  render(<TemplatePage token={TOKEN} version={o.version ?? 1} template={o.template ?? template()} signedIn={server.signedIn} saved={o.saved ?? null} available={available} />);
};
const comeBack = (notice: string | null = null) => {
  cleanup();
  window.history.replaceState(null, "", "/t/save");
  render(<SaveGuestPage signedIn={server.signedIn} available={available} notice={notice} />);
};
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const titles = () => [...document.querySelectorAll(".cand-title")].map((e) => e.textContent!);
/** The pair on screen, once it can be answered: Play ignores a second answer while the last pair leaves (280 ms). */
const pair = async () => {
  await act(() => new Promise((r) => setTimeout(r, 300)));
  await waitFor(() => expect(document.querySelector<HTMLButtonElement>(".play-actions .act")?.disabled).toBe(false));
  return titles();
};
const key = (k: string) => fireEvent.keyDown(window, { key: k });
const answer = async (k = "ArrowLeft") => {
  await pair();
  key(k);
};
const kept = () => JSON.parse(localStorage.getItem(`swipesort:guest:${TOKEN}:1`)!) as { actions: GuestAction[]; seed: string };
const ranked = () => [...document.querySelectorAll(".pub-row .pub-title")].map((e) => e.textContent);
const start = async (o?: Parameters<typeof visit>[0]) => {
  visit(o);
  click("Start ranking");
  return pair();
};
const savedLink = () => waitFor(() => (screen.getByRole("link", { name: "Open your pile" }) as HTMLAnchorElement).getAttribute("href"));

describe("a template's page", () => {
  it("shows the question, how many, a sample and nothing about an account", () => {
    visit({ template: template(30, { creator: "Ana" }) });
    expect(screen.getByRole("heading", { name: "Best albums" })).toBeTruthy();
    for (const text of ["Which do you prefer?", "Whole albums only.", "30 items to rank · from Ana"]) expect(screen.getByText(text)).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Some of them" })).getAllByRole("listitem")).toHaveLength(6);
    expect(screen.queryByText(/Sign in/)).toBeNull();
  });

  it("credits where the items came from", () => {
    visit({ template: template(3, { unit: "movie" }) });
    expect(screen.getByText(/not endorsed or certified by Trakt/)).toBeTruthy();
    visit({ template: template(3, { unit: "book" }) });
    expect(screen.getByRole("link", { name: "Hardcover" })).toBeTruthy();
  });
});

for (const [where, viewport] of [["a phone", PHONE], ["a desktop", null]] as const) {
  describe(`ranking on ${where}`, () => {
    beforeEach(() => void (viewport && setViewport(viewport)));

    it("goes straight to comparing, and asks two people different things", async () => {
      const first = await start();
      localStorage.clear();
      const second = await start();
      expect(second).not.toEqual(first);
    });

    it("chooses by tap, ties, skips and undoes", async () => {
      const [left] = await start();
      fireEvent.click(document.querySelector(".cand.a .cand-pick")!);
      await waitFor(() => expect(kept().actions).toMatchObject([{ t: "judge", r: "a" }]));
      await pair();
      click(/^Tie/);
      const third = await pair();
      click(/^Skip/);
      await pair();
      click(/^Undo/);
      expect(await pair()).toEqual(third);
      expect(kept().actions).toMatchObject([{ t: "judge" }, { t: "judge", r: "tie" }, { t: "skip" }, { t: "undo", ref: 3 }]);
      click("Ranking so far");
      expect(ranked()).toContain(left);
      expect(screen.getByText(/of 30 items ranked, from 2 choices/)).toBeTruthy();
    });

    it("resumes after a reload on the same pair, and starts over only when told to", async () => {
      await start();
      await answer();
      await answer();
      const next = await pair();
      visit();
      expect(screen.getByText("You have 2 choices here.")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Start ranking" })).toBeNull();
      click("Resume");
      expect(await pair()).toEqual(next);
      const { seed } = kept();
      visit();
      click("Start over");
      expect(kept().actions).toHaveLength(2);
      fireEvent.click(within(screen.getByRole("dialog", { name: "Start over" })).getByRole("button", { name: "Start over" }));
      await pair();
      expect(kept().actions).toEqual([]);
      expect(kept().seed).not.toBe(seed);
    });

    it("keeps everything through a passkey made on the same page", async () => {
      await start();
      await answer();
      await answer("ArrowRight");
      click("Ranking so far");
      click("Save as my pile");
      expect(claims).toHaveLength(0);
      click("Create a passkey");
      expect(await savedLink()).toBe("/s/pile-1");
      expect(claims).toHaveLength(1);
      expect(claims[0].actions).toMatchObject([{ t: "judge", r: "a" }, { t: "judge", r: "b" }]);
      expect(guestActionsValid(claims[0].actions, new Set(template().entries.map((e) => e.id)))).toBe(true);
      expect(localStorage).toHaveLength(0);
    });
  });
}

describe("no more pairs", () => {
  it("says so, and can put back what was excluded", async () => {
    await start({ template: template(2) });
    await answer();
    await screen.findByText("No more pairs this session.");
    click("See pile");
    expect(ranked()).toHaveLength(2);
    click("Keep ranking");
    await pair();
    fireEvent.click(document.querySelector(".cand.a .cand-more button")!);
    fireEvent.click(screen.getByRole("menuitem", { name: /Exclude from this pile/ }));
    await screen.findByText("Add at least two items to compare.");
    expect(screen.queryByRole("button", { name: "Edit pile" })).toBeNull();
    click("Restore items");
    await pair();
  });
});

describe("saving", () => {
  const toRanking = async (n = 1) => {
    await start();
    for (let i = 0; i < n; i++) await answer();
    click("Ranking so far");
  };

  it("comes back from a service to a page that knows no token, and saves by itself", async () => {
    await toRanking(2);
    click("Save as my pile");
    const link = screen.getByRole("link", { name: "Continue with Trakt" });
    expect(link.getAttribute("href")).toBe("/api/auth/trakt/start?return=/t/save");
    link.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(link);
    server.signedIn = true;
    comeBack();
    expect(await savedLink()).toBe("/s/pile-1");
    expect(claims.map((c) => c.actions.length)).toEqual([2]);
    comeBack();
    expect(await screen.findByText("Nothing to save here")).toBeTruthy();
  });

  it("still has the ranking when signing in was cancelled", async () => {
    await toRanking();
    click("Save as my pile");
    const link = screen.getByRole("link", { name: "Continue with Hardcover" });
    link.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(link);
    comeBack("Sign-in was cancelled on Hardcover.");
    await screen.findByText("Sign-in was cancelled on Hardcover.");
    expect(ranked()).toHaveLength(2);
    expect(claims).toHaveLength(0);
    click("Keep ranking");
    await pair();
  });

  it("makes one pile however often it is saved", async () => {
    server.signedIn = true;
    await toRanking();
    dropAnswer = true;
    click("Save as my pile");
    click("Saving…");
    await screen.findByText("You appear to be offline");
    expect(piles.size).toBe(1);
    click("Save as my pile");
    expect(await savedLink()).toBe("/s/pile-1");
    expect(claims.map((c) => c.claimId)).toEqual([claims[0].claimId, claims[0].claimId]);
    expect(piles.size).toBe(1);
  });

  it("offers the pile already saved, and makes another only when asked", async () => {
    server.signedIn = true;
    visit({ saved: "pile-0" });
    expect(await savedLink()).toBe("/s/pile-0");
    piles.set("earlier", { id: "pile-0", actions: 4 });
    click("Start over");
    await answer();
    click("Ranking so far");
    click("Save as my pile");
    const dialog = await screen.findByRole("dialog", { name: "Already saved" });
    expect(within(dialog).getByRole("link", { name: "Open that pile" }).getAttribute("href")).toBe("/s/pile-0");
    expect(piles.size).toBe(1);
    expect(kept().actions).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole("button", { name: "Save as another pile" }));
    expect(await savedLink()).toBe("/s/pile-2");
    expect(claims.at(-1)).toMatchObject({ another: true });
  });

  it("asks to sign in again when the session has ended", async () => {
    server.signedIn = true;
    await toRanking();
    server.signedIn = false;
    click("Save as my pile");
    expect(await screen.findByRole("dialog", { name: "Save your ranking" })).toBeTruthy();
    expect(kept().actions).toHaveLength(1);
  });

  it("goes on offline, and says when saving can't", async () => {
    server.signedIn = true;
    await start();
    offline = true;
    await answer();
    await answer();
    click("Ranking so far");
    click("Save as my pile");
    await screen.findByText("You appear to be offline");
    expect(kept().actions).toHaveLength(2);
  });
});

describe("versions and withdrawal", () => {
  it("resumes the version that was started, or starts over with the new one", async () => {
    await start();
    await answer();
    visit({ version: 2, template: template(5, { title: "Second" }) });
    expect(screen.getByText(/in an earlier version of this template/)).toBeTruthy();
    click("Resume");
    await pair();
    expect(document.querySelector(".play-shelf")!.textContent).toBe("Best albums");
    visit({ version: 2, template: template(5, { title: "Second" }) });
    click("Start over with the new version");
    fireEvent.click(within(screen.getByRole("dialog", { name: "Start over" })).getByRole("button", { name: "Start over" }));
    await pair();
    expect(document.querySelector(".play-shelf")!.textContent).toBe("Second");
    expect(localStorage.getItem(`swipesort:guest:${TOKEN}:1`)).toBeNull();
  });

  it("can't be started from a page left open, and says why", async () => {
    visit();
    withdrawn = true;
    click("Start ranking");
    expect(await screen.findByRole("heading", { name: "This template isn't available" })).toBeTruthy();
  });

  it("can't be saved either", async () => {
    server.signedIn = true;
    await start();
    await answer();
    click("Ranking so far");
    withdrawn = true;
    click("Save as my pile");
    expect(await screen.findByRole("heading", { name: "This template isn't available" })).toBeTruthy();
    expect(piles.size).toBe(0);
  });
});

describe("what a browser keeps", () => {
  it("ignores a kept ranking that couldn't have happened", async () => {
    await start();
    await answer();
    const p = kept();
    localStorage.setItem(`swipesort:guest:${TOKEN}:1`, JSON.stringify({ ...p, actions: [{ t: "judge", a: id(0), b: "nope00000000", r: "a" }] }));
    visit();
    expect(screen.getByRole("button", { name: "Start ranking" })).toBeTruthy();
    localStorage.setItem(`swipesort:guest:${TOKEN}:1`, "{");
    visit();
    expect(screen.getByRole("button", { name: "Start ranking" })).toBeTruthy();
  });

  it("goes on without storage, and warns", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await start();
    await answer();
    expect(screen.getByText("Not saved")).toBeTruthy();
    click("Ranking so far");
    expect(screen.getByText(/isn't keeping your ranking/)).toBeTruthy();
    await waitFor(() => expect(ranked()).toHaveLength(2));
  });

  it("follows another tab that went on with the same ranking", async () => {
    await start();
    await answer();
    const k = `swipesort:guest:${TOKEN}:1`;
    const p = kept();
    const actions = [...p.actions, { t: "judge", a: id(3), b: id(4), r: "a" }];
    localStorage.setItem(k, JSON.stringify({ ...p, actions }));
    act(() => void window.dispatchEvent(new StorageEvent("storage", { key: k, newValue: "x" })));
    await answer();
    expect(kept().actions).toHaveLength(3);
  });
});
