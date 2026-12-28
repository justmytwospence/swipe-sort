// @vitest-environment jsdom
// The Share dialog's link step: the system share sheet on a touch screen, a plain copy on a desktop.
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicShelf as PublicShelfData } from "@/domain/types";
import { PublicShelf } from "@/ui/PublicShelf";
import { ShareDialog } from "@/ui/Share";
import { FakeServer, installDomPolyfills, PHONE, resetViewport, setViewport } from "./ui-support";

installDomPolyfills();
beforeEach(() => {
  vi.stubGlobal("fetch", new FakeServer().fetch);
});
afterEach(() => {
  resetViewport();
  cleanup();
  Reflect.deleteProperty(navigator, "share");
  Reflect.deleteProperty(navigator, "clipboard");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Share link step", () => {
  const URL_ = "https://swipesort.net/p/abc";
  /** Walks the dialog to the published link, with the preview and publish calls answered. */
  async function publish() {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const payload = { title: "Pile", question: null, scope: { kind: "ranking" }, unit: "movie", entries: [], publishedAt: new Date(0).toISOString() };
        const body = String(url).endsWith("/preview") ? { payload, digest: "d", revision: 1, omitted: { nonPublic: 0, unplaced: 0, excluded: 0 }, enabled: true } : { url: URL_, publishedAt: new Date(0).toISOString() };
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    render(<ShareDialog unit="movie" open onClose={() => {}} shelfId="x" shelfName="Pile" question="Q?" topN={5} publishing current={null} onChanged={() => {}} />);
    const check = await screen.findByRole("checkbox", { name: /checked the movies/ });
    await waitFor(() => expect((check as HTMLInputElement).disabled).toBe(false));
    fireEvent.click(check);
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await screen.findByText("It's live");
  }

  it("copies the link on a desktop, even where navigator.share exists", async () => {
    const writeText = vi.fn(async () => undefined);
    const nav = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText }, share: nav });
    await publish();
    expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await screen.findByRole("button", { name: "Copied" });
    expect(writeText).toHaveBeenCalledWith(URL_);
    expect(nav).not.toHaveBeenCalled();
  });

  it("offers the system share sheet on a touch screen", async () => {
    setViewport(PHONE);
    const nav = vi.fn(async () => undefined);
    Object.assign(navigator, { share: nav });
    await publish();
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    await screen.findByRole("button", { name: "Shared" });
    expect(nav).toHaveBeenCalledWith(expect.objectContaining({ url: URL_, title: "Pile" }));
  });

  it("falls back to copying on a touch screen with no share sheet, and says so", async () => {
    setViewport(PHONE);
    const writeText = vi.fn(async () => undefined);
    Reflect.deleteProperty(navigator, "share");
    Object.assign(navigator, { clipboard: { writeText } });
    await publish();
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    await screen.findByRole("button", { name: "Copied" });
    expect(writeText).toHaveBeenCalledWith(URL_);
  });

  it("stays quiet when the share sheet is dismissed", async () => {
    setViewport(PHONE);
    Object.assign(navigator, { share: vi.fn(async () => Promise.reject(new DOMException("closed", "AbortError"))) });
    await publish();
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    await Promise.resolve();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Share" })).toBeTruthy();
  });
});

describe("Share preview", () => {
  const payload: PublicShelfData = {
    title: "Pile",
    question: null,
    scope: { kind: "ranking" },
    publishedAt: new Date(0).toISOString(),
    entries: Array.from({ length: 60 }, (_, i) => ({ rank: i + 1, tier: null, title: `Book ${i + 1}`, authors: [], covers: [], members: 1 })),
  };

  it("is a focusable scroll region holding every entry, with Publish after it", async () => {
    setViewport(PHONE);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ payload, digest: "d", revision: 1, omitted: { nonPublic: 0, unplaced: 0, excluded: 0 }, enabled: true }), { status: 200 })));
    render(<ShareDialog open onClose={() => {}} shelfId="x" shelfName="Pile" question="" topN={5} publishing current={null} onChanged={() => {}} />);
    const preview = await screen.findByRole("region", { name: "Preview of the public page, scrollable" });
    expect(preview.getAttribute("tabindex")).toBe("0");
    expect(within(preview).getAllByRole("listitem")).toHaveLength(60);
    expect(preview.compareDocumentPosition(screen.getByRole("button", { name: "Publish" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("stays bounded on a phone", () => {
    const css = readFileSync("src/ui/public.css", "utf8");
    expect(css).toMatch(/@media \(max-width: 599px\) \{\s*\.pub-mini \{\s*max-height: min\(/);
    expect(css).not.toMatch(/max-height: none/);
  });

  it("leaves the public page without a scroll region of its own", () => {
    render(<PublicShelf shelf={payload} takedownEmail={null} />);
    expect(screen.queryByRole("region")).toBeNull();
    expect(document.querySelector(".pub-mini")).toBeNull();
  });
});
