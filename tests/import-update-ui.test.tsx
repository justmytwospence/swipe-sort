// @vitest-environment jsdom
// New pile from a specialised reader, and Update from file: what is sent, what is kept on the
// device, and the match by hand when this device has no keys.
import "fake-indexeddb/auto";
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seasonOver } from "@/client/adapters/teams";
import { forgetFeeds } from "@/client/feedCache";
import { emptySelection, selectRows, type AdapterPreview } from "@/client/importAdapters";
import { forgetImports, keepImport, keptImport, newSecret, rowKeys } from "@/client/importIdentity";
import { describePlan, planRefresh } from "@/domain/importRefresh";
import type { ImportRequest, RefreshRequest } from "@/domain/import";
import { ImportPile } from "@/ui/ImportPile";
import { UpdateImport } from "@/ui/UpdateImport";
import { installDomPolyfills } from "./ui-support";

const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav, useSearchParams: () => new URLSearchParams(), usePathname: () => "/new" }));
vi.mock("@/client/library", async (original) => ({ ...(await original<typeof import("@/client/library")>()), currentMe: () => ({ account: { id: "me" } }), loadMe: async () => ({ account: { id: "me" } }), reloadMedia: async () => {} }));
vi.mock("@/client/shelves", () => ({ reloadShelves: async () => {} }));
vi.mock("@/client/store", async (original) => ({ ...(await original<typeof import("@/client/store")>()), shelfStore: () => ({ reload: async () => {} }) }));

installDomPolyfills();
configure({ asyncUtilTimeout: 5000 });

/** A server with one import, planned by the same code the real one uses. */
let sent: { url: string; body: unknown }[];
let stored: { id: number; key: string | null; name: string; subtitle: string | null; image: null; removed: boolean }[];
let historical: boolean;
let adapter: string;
/** What the server says about a feed's address: its text, or a status. */
let feeds: Record<string, string | number>;
/** Holds the answer to a comparison back until it resolves. */
let held: Promise<void> | null;
beforeEach(async () => {
  held = null;
  sent = [];
  historical = false;
  adapter = "teams";
  feeds = {};
  await forgetImports();
  await forgetFeeds();
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (init?.method !== "POST") {
      if (url.startsWith("/api/shelves/")) return json({ shelf: { name: "League", config: { importId: "imp" } } });
      return json({ id: "imp", revision: 0, adapter, historical, keyed: stored.every((r) => r.key), rows: stored });
    }
    const body = JSON.parse(String(init.body));
    sent.push({ url, body });
    if (url === "/api/feeds") {
      const reply = feeds[body.url] ?? 422;
      return typeof reply === "string" ? json({ text: reply, etag: '"v1"' }) : json({ error: "feed_unreachable", message: "That feed couldn't be read. Check its address." }, reply);
    }
    if (url === "/api/imports") return json({ id: "pile" }, 201);
    if (url.endsWith("/refresh")) return json({ id: "pile", revision: 1, copies: ["copy"] });
    await held;
    const plan = planRefresh(stored, body.rows, body.links, body.keepMissing, body.sameSource);
    return typeof plan === "string" ? json({ error: plan, message: "Nothing in this file matches this pile." }, 422) : json({ digest: "d", revision: 0, ...describePlan(plan), otherPiles: 0 });
  });
});
afterEach(() => {
  cleanup();
  nav.push.mockReset();
  vi.unstubAllGlobals();
});

const choose = (text: string, label = "Choose a file to import") => fireEvent.change(screen.getByLabelText(label), { target: { files: [new File([text], "league.csv")] } });
const ROSTER = "Team ID,Team,City,Division,Season\nsecret-1,Lakers,Los Angeles,West,2031-32\nsecret-2,Clippers,Los Angeles,West,2031-32\nsecret-3,Celtics,Boston,East,2031-32\n";
const last = <T,>() => sent.at(-1)!.body as T;

describe("New pile from a roster", () => {
  it("starts from a ready-made league, filtered to one division", async () => {
    render(<ImportPile />);
    fireEvent.click(screen.getByRole("button", { name: "Sports teams" }));
    fireEvent.click(screen.getByRole("button", { name: "NBA 2025-26" }));
    expect(screen.getByLabelText("Preview").textContent).toContain("30 items");
    fireEvent.click(within(screen.getByLabelText("Filters")).getByRole("button", { name: /Pacific/ }));
    expect(screen.getByLabelText("Preview").textContent).toContain("5 items");
    fireEvent.click(screen.getByRole("button", { name: "Who is strongest right now?" }));
    fireEvent.click(screen.getByRole("button", { name: "Create pile" }));
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith("/s/pile"));
    const body = last<ImportRequest>();
    expect(body).toMatchObject({ name: "NBA 2025-26", question: "Who is strongest right now?", adapter: "teams", historical: true });
    expect(body.rows).toHaveLength(5);
    expect(body.rows.every((r) => r.key?.length === 43)).toBe(true);
    expect(JSON.stringify(body)).not.toContain("nba-");
    expect((await keptImport("me", body.importId))?.selection.filters).toEqual({ division: ["Pacific"] });
  });

  it("sends your names and no ids, and leaves out what you untick", async () => {
    render(<ImportPile />);
    fireEvent.click(screen.getByRole("button", { name: "Sports teams" }));
    choose(ROSTER);
    const name = await screen.findByLabelText("Name of Lakers");
    fireEvent.change(name, { target: { value: "Lake Show" } });
    fireEvent.blur(name);
    fireEvent.click(screen.getByLabelText("Include Celtics"));
    fireEvent.click(screen.getByRole("button", { name: "Create pile" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(last<ImportRequest>().rows.map((r) => [r.name, r.subtitle])).toEqual([["Lake Show", "Los Angeles · West"], ["Clippers", "Los Angeles · West"]]);
    expect(JSON.stringify(sent)).not.toContain("secret");
  });

  it("keys any list by its ID column", async () => {
    render(<ImportPile />);
    choose("ID,Title\nprivate-9,One\nprivate-8,Two\n");
    expect(((await screen.findByLabelText("ID column")) as HTMLSelectElement).value).toBe("0");
    fireEvent.click(screen.getByRole("button", { name: "Create pile" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(last<ImportRequest>()).toMatchObject({ adapter: "list", rows: [{ name: "One" }, { name: "Two" }] });
    expect(last<ImportRequest>().rows.every((r) => r.key)).toBe(true);
    expect(JSON.stringify(sent)).not.toContain("private");
  });

  it("says which IDs are wrong", async () => {
    render(<ImportPile />);
    fireEvent.click(screen.getByRole("button", { name: "Sports teams" }));
    choose("Team ID,Team\n1,A\n1,B\n");
    expect((await screen.findAllByText(/Row 3: Team ID repeats row 2/)).length).toBeGreaterThan(0);
    expect((screen.getByRole("button", { name: "Create pile" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("knows when a season is over", () => {
    const on = (y: number, m: number) => new Date(y, m, 15);
    expect(seasonOver("2025-26", on(2026, 3))).toBe(false);
    expect(seasonOver("2025-26", on(2026, 8))).toBe(true);
    expect(seasonOver("1999-00", on(2000, 1))).toBe(false);
    expect(seasonOver("2025", on(2025, 11))).toBe(false);
    expect(seasonOver("2025", on(2026, 0))).toBe(true);
    expect(seasonOver("Spring", on(2026, 0))).toBe(false);
  });
});

describe("New pile from trails", () => {
  it("corrects a distance in place, in the units shown, and takes it back", async () => {
    render(<ImportPile />);
    fireEvent.click(screen.getByRole("button", { name: "Trails and hikes" }));
    const pts = [[40, 0], [40.01, 0], [40.01, 0.02]].map(([lat, lon]) => `<trkpt lat="${lat}" lon="${lon}"/>`).join("");
    const files = [new File([`<gpx><trk><name>Bend</name><trkseg>${pts}</trkseg></trk></gpx>`], "a.gpx"), new File(["Trail,Distance\nRim Walk,5 mi\n"], "b.csv")];
    fireEvent.change(screen.getByLabelText("Choose files to import"), { target: { files } });
    const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
    await screen.findByLabelText("Name of Rim Walk");
    const type = (name: string, value: string) => (fireEvent.change(field(name), { target: { value } }), fireEvent.blur(field(name)));
    // Only the row with a route has an outline.
    expect(screen.getByLabelText("Preview").querySelectorAll("svg.im-outline")).toHaveLength(1);

    for (const bad of ["-3", "far", "1e9", "."]) {
      type("Distance of Rim Walk, miles", bad);
      expect(field("Distance of Rim Walk, miles").value).toBe("5");
    }
    type("Distance of Rim Walk, miles", "6.2");
    type("Gain of Rim Walk, feet", "1,200");
    expect(field("Subtitle of Rim Walk").value).toBe("6.2 mi · 1,200 ft gain");
    fireEvent.click(screen.getByLabelText("Kilometers and meters"));
    expect([field("Distance of Rim Walk, km").value, field("Gain of Rim Walk, m").value]).toEqual(["9.98", "366"]);
    fireEvent.click(screen.getByLabelText("Miles and feet"));
    expect([field("Distance of Rim Walk, miles").value, field("Gain of Rim Walk, feet").value]).toEqual(["6.2", "1200"]);
    type("Distance of Rim Walk, miles", "");
    expect(field("Subtitle of Rim Walk").value).toBe("1,200 ft gain");

    fireEvent.click(screen.getByRole("button", { name: "Create pile" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    const body = last<ImportRequest>();
    expect(body.rows.map((r) => [r.name, r.subtitle, !!r.details?.outline])).toEqual([["Bend", expect.stringContaining("mi"), true], ["Rim Walk", "1,200 ft gain", false]]);
    await waitFor(async () => expect(Object.values((await keptImport("me", body.importId))!.selection.values!)).toEqual([{ distance: null, gain: expect.closeTo(365.76) }]));

    fireEvent.click(screen.getByRole("button", { name: "Use the file's numbers for Rim Walk" }));
    expect(field("Subtitle of Rim Walk").value).toBe("5.0 mi");
  });
});

describe("Update from file", () => {
  const keep = async () => {
    const secret = (await newSecret())!;
    const keys = await rowKeys(secret, ["id:secret-1", "id:secret-2", "id:secret-3"]);
    stored = [
      { id: 1, key: keys[0], name: "Lakers", subtitle: "Los Angeles · West", image: null, removed: false },
      { id: 2, key: keys[1], name: "Clippers", subtitle: "Los Angeles · West", image: null, removed: false },
      { id: 3, key: keys[2], name: "Celtics", subtitle: "Boston · East", image: null, removed: false },
    ];
    return secret;
  };
  const NEXT = "Team ID,Team,City,Division,Season\nsecret-3,Celtics,Boston,East,2032-33\nsecret-2,Clippers,San Diego,West,2032-33\nsecret-4,Sonics,Seattle,West,2032-33\n";

  it("drops the answer about a file you have since replaced", async () => {
    const secret = await keep();
    await keepImport("me", "imp", { secret, selection: emptySelection() });
    let release = () => {};
    held = new Promise((r) => (release = r));
    render(<UpdateImport id="pile" />);
    await screen.findByText("League");
    choose(NEXT);
    fireEvent.click(await screen.findByRole("button", { name: "See what changes" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    fireEvent.click(screen.getByLabelText("Include Clippers"));
    release();
    await waitFor(() => expect((screen.getByRole("button", { name: "See what changes" }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByRole("region", { name: "Changes" })).toBeNull();
  });

  it("matches by the keys on this device and asks before taking items out", async () => {
    const secret = await keep();
    await keepImport("me", "imp", { secret, selection: emptySelection() });
    render(<UpdateImport id="pile" />);
    await screen.findByText("League");
    choose(NEXT);
    fireEvent.click(await screen.findByRole("button", { name: "See what changes" }));
    const changes = await screen.findByRole("region", { name: "Changes" });
    expect(changes.textContent).toContain("Clippers (Los Angeles · West) → Clippers (San Diego · West)");
    expect(within(changes).getByText("Sonics (Seattle · West)")).toBeTruthy();
    expect(within(changes).getByText("Lakers (Los Angeles · West)")).toBeTruthy();
    const update = within(changes).getByRole("button", { name: "Update pile" }) as HTMLButtonElement;
    expect(update.disabled).toBe(true);
    fireEvent.click(within(changes).getByLabelText("Take 1 item out of the pile"));
    fireEvent.click(update);
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith("/s/pile"));
    expect(last<RefreshRequest>()).toMatchObject({ pile: "pile", digest: "d" });
    expect(last<RefreshRequest>().links).toBeUndefined();
    expect(JSON.stringify(sent)).not.toContain("secret");
    // The other pile's copy of the import opens with the same secret.
    expect(await keptImport("me", "copy")).not.toBeNull();
  });

  it("without keys here, matches by name and lets you match the rest", async () => {
    await keep();
    render(<UpdateImport id="pile" />);
    await screen.findByText("League");
    choose(NEXT);
    fireEvent.click(await screen.findByRole("button", { name: "See what changes" }));
    const match = await screen.findByRole("region", { name: "Match the items" });
    expect(sent).toHaveLength(0);
    expect(match.textContent).toContain("1 matched by the same name, 2 to check");
    fireEvent.change(within(match).getByLabelText("Row for Clippers"), { target: { value: "1" } });
    fireEvent.click(within(match).getByRole("button", { name: "See what changes" }));
    await screen.findByRole("region", { name: "Changes" });
    expect(last<RefreshRequest>().links!.map((l) => l.id).sort()).toEqual([2, 3]);
    expect(screen.getByText(/Clippers \(Los Angeles · West\) → /)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Take 1 item out of the pile"));
    fireEvent.click(screen.getByRole("button", { name: "Update pile" }));
    await waitFor(() => expect(nav.push).toHaveBeenCalled());
    expect(await keptImport("me", "imp")).not.toBeNull();
  });

  it("offers matching by hand when nothing in the file has a known key, and confirms a past season", async () => {
    const secret = await keep();
    historical = true;
    await keepImport("me", "imp", { secret, selection: emptySelection() });
    render(<UpdateImport id="pile" />);
    await screen.findByText("League");
    choose("Team,City,Division\nLakers,Los Angeles,West\nClippers,Los Angeles,West\nCeltics,Boston,East\n");
    fireEvent.click(await screen.findByRole("button", { name: "See what changes" }));
    fireEvent.click(await screen.findByRole("button", { name: "Match them by hand" }));
    fireEvent.click(within(await screen.findByRole("region", { name: "Match the items" })).getByRole("button", { name: "See what changes" }));
    fireEvent.click(await screen.findByLabelText("This is a past season. Change it anyway"));
    fireEvent.click(screen.getByRole("button", { name: "Update pile" }));
    await waitFor(() => expect(last<RefreshRequest>().confirmHistorical).toBe(true));
  });
});

describe("feeds from the web", () => {
  const rss = (title: string, ...ids: number[]) => `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>${title}</title>${ids.map((i) => `<item><guid isPermaLink="false">${i}</guid><title>${title} ${i}</title><link>https://pages.example/${i}</link><pubDate>Wed, 04 Mar 2026 10:00:00 GMT</pubDate></item>`).join("")}</channel></rss>`;
  const outline = (title: string, url: string) => `<outline title="${title}" xmlUrl="${url}"/>`;
  const OPML = `<opml version="2.0"><body><outline text="PRIVATEFOLDER">${outline("Alpha", "https://alpha.example/feed")}${outline("Beta", "https://beta.example/feed")}</outline>${outline("Beta too", "https://beta.example/feed")}${outline("Broken", "nope")}${outline("Mine", "https://mine.example/feed?token=s3cr3t")}</body></opml>`;
  const web = () => screen.getByRole("region", { name: "From the web" });
  const row = (label: string) => within(web()).getByText(label, { exact: false, selector: ".im-remote > span" }).closest("li")!;
  const press = (name: string) => fireEvent.click(within(web()).getByRole("button", { name }));
  const add = (url: string) => {
    fireEvent.change(screen.getByLabelText("Feed address"), { target: { value: url } });
    fireEvent.submit(screen.getByLabelText("Feed address").closest("form")!);
  };
  const upload = (text: string, name: string) => fireEvent.change(screen.getByLabelText("Choose files to import"), { target: { files: [new File([text], name)] } });

  it("reads each feed when asked, says which one failed and lets you try that one again", async () => {
    feeds = { "https://alpha.example/feed": rss("Alpha", 1, 2), "https://gamma.example/feed": rss("Gamma", 1) };
    render(<ImportPile />);
    fireEvent.click(screen.getByRole("button", { name: "Blogs and articles" }));
    upload(OPML, "subs.opml");
    await within(await screen.findByRole("region", { name: "From the web" })).findByText(/^3 feeds listed/);
    expect(web().textContent).toContain("3 feeds listed, 1 listed twice, 1 without a usable address.");
    expect(within(web()).queryByText("Mine")).toBeNull();
    expect(sent).toEqual([]);

    // Both at once: the one that fails holds nothing up.
    press("Get articles of Beta");
    press("Get articles of Alpha");
    await waitFor(() => expect(row("Alpha").textContent).toBe("Alpha 2 itemsRefresh"));
    expect((await within(row("Beta")).findByRole("alert")).textContent).toContain("couldn't be read");
    expect(within(row("Alpha")).queryByRole("alert")).toBeNull();
    expect(web().textContent).toContain("1 read, 1 failed.");
    feeds["https://beta.example/feed"] = rss("Beta", 1);
    press("Retry Beta");
    await waitFor(() => expect(row("Beta").textContent).toBe("Beta 1 itemRefresh"));
    expect(web().textContent).toContain("2 read.");

    // By address, twice: one feed. And again from its row, with more in it.
    add("https://gamma.example/feed");
    await waitFor(() => expect(row("Gamma").textContent).toBe("Gamma 1 itemRefresh"));
    add("HTTPS://gamma.example/feed#top");
    await waitFor(() => expect((screen.getByLabelText("Feed address") as HTMLInputElement).value).toBe(""));
    feeds["https://alpha.example/feed"] = rss("Alpha", 2, 3, 4);
    press("Refresh Alpha");
    await waitFor(() => expect(row("Alpha").textContent).toBe("Alpha 3 itemsRefresh"));
    expect(screen.getAllByRole("button", { name: /^Remove / }).map((b) => b.getAttribute("aria-label"))).toEqual(["Remove subs", "Remove Alpha", "Remove Beta", "Remove Gamma"]);
    add("https://private.example/feed?token=s3cr3t");
    expect((await within(web()).findByRole("alert")).textContent).toContain("looks private to you");

    fireEvent.click(screen.getByRole("radio", { name: "Articles (5)" }));
    fireEvent.click(screen.getByRole("button", { name: "Create pile" }));
    await waitFor(() => expect(sent.at(-1)!.url).toBe("/api/imports"));
    const body = last<ImportRequest>();
    expect(body.rows[0]).toEqual({ name: "Alpha 2", subtitle: "Alpha · Mar 4, 2026", details: { originalUrl: "https://pages.example/2" }, key: expect.any(String) });
    expect(JSON.stringify(body)).not.toMatch(/(alpha|beta|gamma|mine)\.example|FOLDER/);
    expect(JSON.stringify(sent)).not.toMatch(/s3cr3t|FOLDER/);
    await waitFor(async () => expect((await keptImport("me", body.importId))?.selection.sources).toEqual(["https://alpha.example/feed", "https://beta.example/feed", "https://gamma.example/feed"]));
  });

  it("adds to a pile whose feed has nothing left in common with it", async () => {
    adapter = "feeds";
    const secret = (await newSecret())!;
    stored = [{ id: 1, key: (await rowKeys(secret, ["item:old"]))[0], name: "Old", subtitle: "Alpha", image: null, removed: false }];
    await keepImport("me", "imp", { secret, selection: { ...emptySelection(), sources: ["https://alpha.example/feed"] } });
    feeds = { "https://alpha.example/feed": rss("Alpha", 8, 9), "https://beta.example/feed": rss("Beta", 1, 2) };
    render(<UpdateImport id="pile" />);
    await screen.findByText("League");
    add("https://beta.example/feed");
    fireEvent.click(await screen.findByRole("button", { name: "See what changes" }));
    // Another feed is as wrong a file as it ever was.
    await screen.findByRole("button", { name: "Match them by hand" });
    expect(last<RefreshRequest>().sameSource).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Remove Beta" }));
    add("https://alpha.example/feed");
    await screen.findByRole("button", { name: "Refresh Alpha" });
    fireEvent.click(await screen.findByRole("button", { name: "See what changes" }));
    const changes = await screen.findByRole("region", { name: "Changes" });
    expect(changes.textContent).toContain("Added 2");
    fireEvent.click(within(changes).getByRole("button", { name: "Update pile" }));
    await waitFor(() => expect(sent.at(-1)!.url).toMatch(/refresh$/));
    expect(last<RefreshRequest>()).toMatchObject({ keepMissing: true, sameSource: true });
    expect(JSON.stringify(last())).not.toContain("alpha.example");
  });
});

describe("selecting rows", () => {
  const preview = {
    rows: [
      { identity: "1", name: "A", subtitle: null, facets: { city: ["x", "y"], km: 5, day: "2025-05-01" } },
      { identity: "2", name: "B", subtitle: "s", facets: { city: null, km: null, day: "2026-05-01" } },
    ],
    filters: [
      { facet: "city", label: "City", kind: "choice" },
      { facet: "km", label: "Km", kind: "number" },
      { facet: "day", label: "Day", kind: "date" },
    ],
  } as Pick<AdapterPreview, "rows" | "filters">;
  const names = (filters: Record<string, unknown>) => selectRows(preview, { ...emptySelection(), filters } as never).map((r) => r.row.name);

  it("filters by values and ranges, and a missing fact is never in a range", () => {
    expect(names({ city: ["y"] })).toEqual(["A"]);
    expect(names({ city: [""] })).toEqual(["B"]);
    expect(names({ km: { max: "10" } })).toEqual(["A"]);
    expect(names({ km: {} })).toEqual(["A", "B"]);
    expect(names({ day: { min: "2026-01-01" } })).toEqual(["B"]);
  });

  it("applies edits but never an empty name", () => {
    const out = selectRows(preview, { ...emptySelection(), edits: { "1": { name: " " }, "2": { subtitle: "" } }, left: ["1"] });
    expect(out.map((r) => [r.row.name, r.row.subtitle, r.left])).toEqual([["A", null, true], ["B", null, false]]);
  });
});
