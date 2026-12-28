// @vitest-environment jsdom
// Making a template from a pile: where it opens from, what the creator reviews and changes, and the link.
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TemplateOptions } from "@/domain/pile-template";
import type { TemplatePreview } from "@/server/pile-templates";
import { setStoreAccount } from "@/client/store";
import { MakeTemplateDialog } from "@/ui/MakeTemplate";
import { FakeServer, installDomPolyfills, PHONE, resetViewport, setViewport } from "./ui-support";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/s/x" }));
installDomPolyfills();

const LINK = "https://swipesort.net/t/abc";
const ITEMS = [
  { key: "m:1", name: "Blue", subtitle: "Joni Mitchell" },
  { key: "m:2", name: "Kid A", subtitle: "" },
  { key: "m:3", name: "Pet Sounds", subtitle: "" },
];
const DEFAULTS: TemplateOptions = { title: "Albums", question: "Which do you prefer?", instructions: "", showCreator: false, includeNonPublic: false, edits: {}, removed: [] };
let calls: { method: string; path: string; body: { options: TemplateOptions; digest?: string } | undefined }[];
/** Answers to requests before the ordinary ones. */
let next: ((method: string, path: string) => Response | null)[];
let current: TemplatePreview["current"];
let creatorName: string | null;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  calls = [];
  next = [];
  current = null;
  creatorName = "Ana";
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    const special = next[0]?.(method, path);
    if (special) return next.shift(), special;
    if (method === "DELETE") return json(200, { ok: true });
    if (!path.endsWith("/preview")) return json(200, { url: current ? null : LINK, version: (current?.version ?? 0) + 1 });
    const o: TemplateOptions = body.options ?? DEFAULTS;
    const entries = ITEMS.filter((i) => !o.removed.includes(i.key)).map((i, n) => ({ id: String(n), name: i.name, subtitle: i.subtitle, art: null, ...o.edits[i.key] }));
    const template = { title: o.title, question: o.question, instructions: o.instructions || null, unit: "item" as const, creator: o.showCreator ? creatorName : null, entries };
    return json(200, { options: o, items: ITEMS, template, art: {}, digest: `d${calls.length}`, omitted: { nonPublic: 0, excluded: 0 }, creatorName, enabled: true, current } satisfies TemplatePreview);
  });
});
afterEach(() => {
  resetViewport();
  cleanup();
  Reflect.deleteProperty(navigator, "share");
  Reflect.deleteProperty(navigator, "clipboard");
  vi.unstubAllGlobals();
});

const open = async () => {
  render(<MakeTemplateDialog open onClose={() => {}} shelfId="x" unit="item" publishing />);
  await screen.findByRole("region", { name: /Preview of the template page/ });
};
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const check = async () => {
  const box = screen.getByRole("checkbox", { name: /checked the items/ }) as HTMLInputElement;
  await waitFor(() => expect(box.disabled).toBe(false), { timeout: 3000 });
  fireEvent.click(box);
};
const type = (label: string, value: string) => fireEvent.change(screen.getByRole("textbox", { name: label }), { target: { value } });
const lastPreview = () => calls.filter((c) => c.path.endsWith("/preview")).at(-1)!.body!.options;

describe("Make template", () => {
  it("publishes exactly what was previewed, after a check, with the name off", async () => {
    await open();
    expect(screen.getByText(/The list itself can be personal/)).toBeTruthy();
    expect((screen.getByRole("switch", { name: /Show your name/ }) as HTMLInputElement).checked).toBe(false);
    expect(button("Publish").disabled).toBe(true);
    await check();
    fireEvent.click(button("Publish"));
    await screen.findByText("It's live");
    expect((screen.getByRole("textbox", { name: "Public link" }) as HTMLInputElement).value).toBe(LINK);
    expect(calls.at(-1)).toMatchObject({ method: "POST", path: "/api/shelves/x/template", body: { options: DEFAULTS, digest: "d1", confirmed: true } });
  });

  it("edits, removes and puts back items, and previews again before publishing", async () => {
    await open();
    await check();
    type("Name of Blue", "Blue (1971)");
    fireEvent.click(button("Remove Kid A"));
    fireEvent.click(button("Remove Pet Sounds"));
    expect(screen.getByText(/needs at least 2 items/)).toBeTruthy();
    fireEvent.click(button("Put back Pet Sounds"));
    expect(button("Publish").disabled).toBe(true);
    const region = screen.getByRole("region", { name: /Preview of the template page/ });
    await waitFor(() => expect(within(region).getAllByText("Blue (1971)").length).toBeGreaterThan(0), { timeout: 3000 });
    expect(within(region).queryByText("Kid A")).toBeNull();
    expect(lastPreview()).toMatchObject({ edits: { "m:1": { name: "Blue (1971)" } }, removed: ["m:2"] });
    // Typing the pile's own label back is no edit at all.
    type("Name of Blue", "Blue");
    await waitFor(() => expect(lastPreview().edits).toEqual({}), { timeout: 3000 });
  });

  it("flags items that look the same and won't publish one without a name", async () => {
    await open();
    type("Name of Pet Sounds", "kid a");
    expect(screen.getByText("2 that look the same")).toBeTruthy();
    expect(screen.getAllByText("Looks the same as another one.")).toHaveLength(2);
    await waitFor(() => expect(lastPreview().edits["m:3"]).toEqual({ name: "kid a" }), { timeout: 3000 });
    await check();
    expect(button("Publish").disabled).toBe(false); // two songs can share a name
    type("Name of Pet Sounds", " ");
    expect(screen.getByText("1 without a name")).toBeTruthy();
    await waitFor(() => expect(lastPreview().edits["m:3"]).toEqual({ name: " " }), { timeout: 3000 });
    await check();
    expect(button("Publish").disabled).toBe(true);
  });

  it("needs a display name to show one", async () => {
    creatorName = null;
    await open();
    expect((screen.getByRole("switch", { name: /Show your name/ }) as HTMLInputElement).disabled).toBe(true);
  });

  it("asks for another look when the pile changed", async () => {
    await open();
    await check();
    next = [(m, path) => (path.endsWith("/template") ? json(409, { error: "stale_preview", message: "stale" }) : null)];
    fireEvent.click(button("Publish"));
    await screen.findByText(/Your pile changed since you last looked/);
    expect((screen.getByRole("checkbox", { name: /checked the items/ }) as HTMLInputElement).checked).toBe(false);
    await check();
    fireEvent.click(button("Publish"));
    await screen.findByText("It's live");
  });

  it("publishes a new version to the same link, and withdraws after a confirmation", async () => {
    current = { version: 1, publishedAt: new Date(0).toISOString() };
    await open();
    await check();
    fireEvent.click(button("Publish new version"));
    await screen.findByText("Version 2 is live");
    expect(screen.queryByRole("textbox", { name: "Public link" })).toBeNull();
    cleanup();
    await open();
    fireEvent.click(button("Withdraw…"));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    fireEvent.click(button("Withdraw"));
    await screen.findByText("Template withdrawn");
    expect(calls.at(-1)).toMatchObject({ method: "DELETE", path: "/api/shelves/x/template" });
  });

  it("hands the link to the share sheet on a touch screen", async () => {
    setViewport(PHONE);
    const share = vi.fn(async () => undefined);
    Object.assign(navigator, { share });
    await open();
    await check();
    fireEvent.click(button("Publish"));
    fireEvent.click(await screen.findByRole("button", { name: "Share" }));
    await screen.findByRole("button", { name: "Shared" });
    expect(share).toHaveBeenCalledWith(expect.objectContaining({ url: LINK, title: "Albums", text: "Which do you prefer?" }));
  });
});

describe("in a pile", () => {
  it("opens from the menu beside Share and from the palette", async () => {
    const { ShelfPage } = await import("@/ui/Shelf");
    const templates = globalThis.fetch;
    const server = new FakeServer("item");
    vi.stubGlobal("fetch", (path: string, init?: RequestInit) => (String(path).includes("/template") ? templates(path, init) : server.fetch(path, init)));
    setStoreAccount("template-test");
    render(<ShelfPage id="make-template" />);
    fireEvent.click(await screen.findByRole("button", { name: "More ways to rank" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Make template…" }));
    expect(await screen.findByRole("dialog", { name: "Make template" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Close" }));
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Command palette" })).getByText("Make template…"));
    expect(await screen.findByRole("dialog", { name: "Make template" })).toBeTruthy();
  });
});
