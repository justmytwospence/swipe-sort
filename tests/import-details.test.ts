// What an imported item keeps for its owner alone: validated, carried through updates and copies, and
// in nothing anyone else can see.
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { requestRow } from "@/client/importAdapters";
import { ImportRow } from "@/domain/import";
import { originalLink } from "@/domain/itemDetails";
import { call, freshDb, request, seedAccount, sessionFor, testEnv } from "./support";

const key = (n: string) => `key-${n}`.padEnd(16, "_");
const LINK = "https://essays.example.com/on-walking";
const OUTLINE = [[0, 0, 50, 100, 100, 20], [10, 10, 20, 20]];

describe("originalLink", () => {
  it("keeps a public page, without its tracking", () => {
    expect(originalLink(` ${LINK}?utm_source=feed&id=7&fbclid=x `)).toBe(`${LINK}?id=7`);
    for (const bad of ["ftp://a.example.com/x", "https://me:pw@a.example.com/", "https://a.example.com:8443/", "http://localhost/x", "http://192.168.1.4/x", "http://[::1]/", "https://nas.local/x", `${LINK}?token=abc`, "https://a.example.com/feed/0a1b2c3d4e5f60718293a4b5c6d7e8f9", "javascript:alert(1)", "", null]) expect([bad, originalLink(bad)]).toEqual([bad, null]);
  });
});

it("sends a row's own fields and never its facts", () => {
  const row = requestRow({ identity: "secret", name: "A", subtitle: null, imageUrl: "http://a.example/x.jpg", details: { originalUrl: LINK }, facets: { date: "2026-01-01" }, flag: "x" }, key("a"));
  expect(row).toEqual({ name: "A", details: { originalUrl: LINK }, key: key("a") });
  expect(ImportRow.safeParse(row).success).toBe(true);
});

describe("private details", () => {
  let session: string;
  let other: string;
  beforeEach(async () => {
    testEnv();
    process.env.COPYRIGHT_CONTACT ??= "x@example.com";
    const base = await freshDb();
    session = await sessionFor(base, await seedAccount(base));
    other = await sessionFor(base, await seedAccount(base, { hardcoverId: 77 }));
  });
  const row = (n: string, details?: object, name = n) => ({ key: key(n), name, ...(details ? { details } : {}) });
  const make = async (rows: object[]) => {
    const importId = randomUUID();
    const r = await call("POST", "/api/imports", { session, body: { importId, name: "Pile", question: "Which?", rows } });
    return { status: r.status, importId, pile: r.body.id as string };
  };
  const items = async (pile: string) => (await call("GET", `/api/shelves/${pile}`, { session })).body.items as { id: number; title: string; originalUrl?: string; image: { url: string } | null }[];
  const update = async (importId: string, pile: string, rows: object[], extra: object = {}) => {
    const body = { pile, rows, ...extra };
    const preview = (await call("POST", `/api/imports/${importId}/preview`, { session, body })).body;
    const r = await call("POST", `/api/imports/${importId}/refresh`, { session, body: { ...body, digest: preview.digest, requestId: randomUUID() } });
    return { preview, status: r.status, body: r.body };
  };

  it("accepts only a public link and a small, placeless outline", async () => {
    const bad = [{ originalUrl: "http://localhost/x" }, { originalUrl: `${LINK}?utm_source=x` }, { outline: [[0, 0]] }, { outline: [[0, 0, 101, 5]] }, { outline: [[40.123, -105.4, 1, 1]] }, { outline: [Array(130).fill(1)] }, { feed: "https://a.example.com" }];
    for (const details of bad) expect([details, (await make([row("a", details), row("b")])).status]).toEqual([details, 422]);
  });

  it("shows them to the owner, draws the outline for no one else, and updates without touching evidence", async () => {
    const { importId, pile } = await make([row("a", { originalUrl: LINK }), row("b", { outline: OUTLINE }), row("c")]);
    const [a, b, c] = await items(pile);
    expect([a.originalUrl, a.image, b.originalUrl, c.image]).toEqual([LINK, null, undefined, null]);
    expect(b.image!.url).toMatch(new RegExp(`^/api/artwork/${b.id}\\?v=[0-9A-Za-z_-]{12}$`));
    const { dispatch } = await import("@/server/routes");
    const drawn = await dispatch(request("GET", b.image!.url, { session }), ["artwork", String(b.id)]);
    const png = Buffer.from(await drawn.arrayBuffer());
    expect([drawn.status, drawn.headers.get("content-type"), png.subarray(1, 4).toString()]).toEqual([200, "image/png", "PNG"]);
    expect((await call("GET", b.image!.url, { session: other })).status).toBe(404);
    expect((await call("GET", `/api/artwork/${c.id}`, { session })).status).toBe(404);

    // Only details change: the preview says so, the ids stay and the drawing is a new image.
    const next = await update(importId, pile, [row("a", { originalUrl: `${LINK}-2` }), row("b", { outline: [OUTLINE[0]] }), row("c")]);
    expect(next.preview).toMatchObject({ added: [], renamed: [], removed: [], unchanged: 3, detailed: 2 });
    const after = await items(pile);
    expect(after.map((i) => i.id)).toEqual([a.id, b.id, c.id]);
    expect(after[0].originalUrl).toBe(`${LINK}-2`);
    expect(after[1].image!.url).not.toBe(b.image!.url);
    // Gone and back, with what the file has then.
    await update(importId, pile, [row("b"), row("c")]);
    await update(importId, pile, [row("a", { originalUrl: LINK }), row("b"), row("c")]);
    const back = await items(pile);
    expect([back[0].id, back[0].originalUrl, back[1].image]).toEqual([a.id, LINK, null]);
  });

  it("draws a title in any script without asking anyone for a font", async () => {
    const { drawnTitle } = await import("@/server/outlineArt");
    expect([drawnTitle("Café – Loop"), drawnTitle("高尾山"), drawnTitle("Loop 🥾"), drawnTitle("x".repeat(90)).length]).toEqual(["Café – Loop", "", "", 71]);
  });

  it("goes along when a pile gets its own copy", async () => {
    const { importId, pile } = await make([row("a", { originalUrl: LINK }), row("b", { outline: OUTLINE })]);
    const { config } = (await call("GET", `/api/shelves/${pile}`, { session })).body.shelf;
    const copy = (await call("POST", "/api/shelves", { session, body: { name: "Copy", question: "Which?", config } })).body.id;
    await update(importId, pile, [row("a"), row("b")]);
    const kept = await items(copy);
    expect([kept[0].originalUrl, !!kept[1].image]).toEqual([LINK, true]);
    expect((await items(pile))[0].originalUrl).toBeUndefined();
  });

  it("lets a known feed move on completely, but only to add", async () => {
    const { importId, pile } = await make([row("a"), row("b")]);
    const rows = [row("c"), row("d")];
    expect((await update(importId, pile, rows, { keepMissing: true })).preview.error).toBe("nothing_matches");
    expect((await update(importId, pile, rows, { sameSource: true })).preview.error).toBe("nothing_matches");
    const moved = await update(importId, pile, rows, { keepMissing: true, sameSource: true });
    expect(moved.preview).toMatchObject({ added: [{ name: "c" }, { name: "d" }], removed: [] });
    expect((await items(pile)).map((i) => i.title)).toEqual(["a", "b", "c", "d"]);
  });

  it("is in no share or template", async () => {
    const { pile } = await make([row("a", { originalUrl: LINK }), row("b", { outline: OUTLINE })]);
    const share = await call("POST", `/api/shelves/${pile}/share/preview`, { session, body: { title: "T", showQuestion: false, scope: { kind: "tiers" }, includeNonPublic: false } });
    const template = await call("POST", `/api/shelves/${pile}/template/preview`, { session, body: { options: null } });
    expect([share.status, template.status]).toEqual([200, 200]);
    for (const seen of [share, template]) expect(JSON.stringify(seen.body)).not.toMatch(/essays\.example|outline|artwork\/|\[0,0/);
  });
});
