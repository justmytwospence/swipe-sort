import "server-only";
import { z } from "zod";
import { beginLink, beginLogin, completeLogin, deleteAccount, describeAccount, logout, openLinkTicket, redeemHandoff, requireAccount, setDisplayName, setHandedness, unlinkProvider, type Account } from "./auth";
import { finishPasskey, PasskeyResponse, passkeyOptions, removePasskey } from "./passkeys";
import { append, startRound } from "./actions";
import { serveArtwork } from "./artwork";
import { assertSameOrigin, body, clientIp, errorResponse, HttpError, json, notFound, rateLimit } from "./http";
import { libraryPage, loadLists, mediaPage, setOverrides } from "./library";
import { fetchFeed, VALIDATOR } from "./feed-fetch";
import { applyRefresh, createImport, importInfo, previewRefresh } from "./import";
import { buildPublic, ownerShare, publish, publishingEnabled, revoke, sharedPoster } from "./shares";
import { claimTemplate, previewTemplate, publicTemplate, publishTemplate, templateArt, templateGone, withdrawTemplate } from "./pile-templates";
import { createShelf, deleteShelf, editShelf, listShelves, loadShelf, projection, shelfContext } from "./shelves";
import { sourceFor } from "./sources";
import { ActionRequest, CLASSIFICATIONS, FORMS, RoundRequest, ShareOptions, ShelfConfig, ShelfInput } from "@/domain/types";
import { IMPORT_MAX_BODY_BYTES, ImportRequest, RefreshRequest } from "@/domain/import";
import { MEDIA_UNITS } from "@/domain/media";
import { ClaimRequest, TEMPLATE_MAX_BODY_BYTES, TemplateOptions } from "@/domain/pile-template";

type Ctx = { req: Request; params: string[]; account: Account };
type Handler = (c: Ctx) => Promise<Response>;
type Route = { method: string; pattern: string[]; auth: boolean; handler: (c: { req: Request; params: string[]; account: Account | null }) => Promise<Response> };

const routes: Route[] = [];
const add = (method: string, path: string, handler: Handler, auth = true) =>
  routes.push({ method, pattern: path.split("/").filter(Boolean), auth, handler: handler as Route["handler"] });

const OverridePatch = z
  .object({
    form: z.enum(FORMS).nullable().optional(),
    classification: z.enum(CLASSIFICATIONS).nullable().optional(),
    labels: z.array(z.string().trim().min(1).max(40)).max(30).nullable().optional(),
  })
  .strict();

// --- auth & account -------------------------------------------------------
add("GET", "auth/start", ({ req }) => beginLogin(req, "hardcover"), false);
add("GET", "auth/callback", ({ req }) => completeLogin(req, "hardcover"), false);
add("GET", "auth/trakt/start", ({ req }) => beginLogin(req, "trakt"), false);
add("GET", "auth/trakt/callback", ({ req }) => completeLogin(req, "trakt"), false);
add("GET", "auth/native/link", ({ req }) => openLinkTicket(req), false);
add("POST", "auth/handoff", ({ req }) => redeemHandoff(req), false);
add("POST", "account/link/:provider", ({ req, account, params }) => beginLink(req, account, params[0]));
add("DELETE", "account/link/:provider", ({ req, account, params }) => unlinkProvider(req, account, params[0]));
add("POST", "passkeys/:purpose/options", ({ req, params }) => passkeyOptions(req, params[0]), false);
add(
  "POST",
  "passkeys/:purpose/verify",
  async ({ req, params }) => {
    const { response } = await body(req, z.object({ response: PasskeyResponse }).strict());
    return finishPasskey(req, params[0], response);
  },
  false,
);
add("DELETE", "passkeys/:id", ({ req, account, params }) => removePasskey(req, account, params[0]));
add("POST", "logout", async ({ req }) => (assertSameOrigin(req), logout(req)), false);
add("DELETE", "account", async ({ req, account }) => (assertSameOrigin(req), deleteAccount(account)));
add("PATCH", "account", async ({ req, account }) => {
  const input = await body(req, z.union([
    z.object({
      displayName: z.string().refine((name) => !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(name))
        .transform((name) => name.trim()).refine((name) => name.length >= 1 && name.length <= 60).nullable(),
    }).strict(),
    z.object({ handedness: z.enum(["left", "right"]) }).strict(),
  ]));
  if ("handedness" in input) {
    await setHandedness(account, input.handedness);
    return json({ handedness: input.handedness });
  }
  await setDisplayName(account, input.displayName);
  return json({ displayName: input.displayName });
});
add("GET", "me", async ({ account }) => json({ ...(await describeAccount(account)), publishing: publishingEnabled() }));

// --- sync & library -------------------------------------------------------
/** One sync protocol for every source; Hardcover's predates the others and keeps its bare path. */
const SyncAction = z.object({ action: z.enum(["start", "continue"]) }).strict();
const syncOf = (source: string) => {
  const sync = sourceFor(source)?.sync;
  if (!sync) throw notFound();
  return sync;
};
for (const path of ["sync", "sync/:source"]) {
  add("GET", path, async ({ account, params }) => json(await syncOf(params[0] ?? "hardcover").status(account)));
  add("POST", path, async ({ req, account, params }) => {
    const sync = syncOf(params[0] ?? "hardcover");
    const { action } = await body(req, SyncAction);
    return json(await sync.step(account, action));
  });
}
/** Sources followed by username, which are never a way to sign in (those link under `account/link`). */
const usernameOf = (source: string) => {
  const username = sourceFor(source)?.username;
  if (!username) throw notFound();
  return username;
};
add("POST", "connections/:source", async ({ req, account, params }) => {
  const source = usernameOf(params[0]);
  const { username } = await body(req, z.object({ username: z.string().max(100) }).strict());
  await rateLimit("action", account.id);
  await source.connect(account.id, username);
  return json({ ok: true });
});
add("DELETE", "connections/:source", async ({ req, account, params }) => {
  const source = usernameOf(params[0]);
  assertSameOrigin(req);
  await source.disconnect(account.id);
  return json({ ok: true });
});
/** Owner-only cached artwork for one media row; never accepts a URL. 404 means "use the typeset cover". */
add("GET", "artwork/:id", ({ account, params }) => serveArtwork(account.id, params[0]));
const LibraryQuery = z
  .object({ unit: z.enum(["book", ...MEDIA_UNITS]).default("book"), importId: z.string().uuid().optional() })
  .refine((q) => !q.importId || q.unit === "item");
add("GET", "library", async ({ req, account }) => {
  const u = new URL(req.url);
  const offset = Math.max(0, Number(u.searchParams.get("offset") ?? 0) || 0);
  const limit = Math.min(2000, Math.max(1, Number(u.searchParams.get("limit") ?? 1000) || 1000));
  const query = LibraryQuery.safeParse({ unit: u.searchParams.get("unit") ?? undefined, importId: u.searchParams.get("importId") ?? undefined });
  if (!query.success) throw new HttpError(422, "invalid", "The request was not valid");
  const { unit, importId } = query.data;
  if (unit !== "book") {
    const media = await mediaPage(account.id, unit, offset, limit, importId);
    return json({ ...media, unit, importId: importId ?? null, revision: account.library_revision });
  }
  const page = await libraryPage(account.id, offset, limit);
  return json({ ...page, lists: offset === 0 ? await loadLists(account.id) : undefined, revision: account.library_revision, lastSyncedAt: account.last_synced_at });
});
add("PATCH", "library", async ({ req, account }) => {
  const b = await body(req, z.object({ bookIds: z.array(z.number().int()).min(1).max(2000), patch: OverridePatch }).strict());
  await rateLimit("action", account.id);
  return json(await setOverrides(account.id, b.bookIds, b.patch));
});
add("PATCH", "library/:book", async ({ req, account, params }) => {
  const b = await body(req, z.object({ revision: z.number().int(), patch: OverridePatch }).strict());
  await rateLimit("action", account.id);
  const id = Number(params[0]);
  if (!Number.isInteger(id)) throw notFound();
  return json(await setOverrides(account.id, [id], b.patch, b.revision));
});

// --- file imports ----------------------------------------------------------
add("POST", "imports", async ({ req, account }) => {
  const input = await body(req, ImportRequest, IMPORT_MAX_BODY_BYTES);
  await rateLimit("action", account.id);
  const r = await createImport(account.id, input);
  return json({ id: r.id }, r.created ? 201 : 200);
});
add("GET", "imports/:id", async ({ account, params }) => json(await importInfo(account.id, params[0])));
add("POST", "imports/:id/preview", async ({ req, account, params }) => {
  const input = await body(req, RefreshRequest, IMPORT_MAX_BODY_BYTES);
  await rateLimit("action", account.id);
  return json(await previewRefresh(account.id, params[0], input));
});
add("POST", "imports/:id/refresh", async ({ req, account, params }) => {
  const input = await body(req, RefreshRequest, IMPORT_MAX_BODY_BYTES);
  await rateLimit("action", account.id);
  return json(await applyRefresh(account.id, params[0], input));
});

// A public feed's text, for the browser to read. Asked for one feed at a time; nothing is kept.
const Address = z.string().max(2048);
const Validator = z.string().regex(VALIDATOR).optional();
add("POST", "feeds", async ({ req, account }) => {
  const { url, since } = await body(req, z.object({ url: Address, since: z.object({ etag: Validator, lastModified: Validator, url: Address.optional() }).strict().optional() }).strict());
  await rateLimit("feed", account.id);
  return json(await fetchFeed(url, since));
});

// --- shelves --------------------------------------------------------------
add("GET", "shelves", async ({ account }) => json({ shelves: await listShelves(account.id) }));
add("POST", "shelves", async ({ req, account }) => {
  const input = await body(req, ShelfInput);
  await rateLimit("action", account.id);
  return json({ id: await createShelf(account.id, input) }, 201);
});
add("GET", "shelves/:id", async ({ account, params }) => json(await loadShelf(account.id, params[0])));
add("PATCH", "shelves/:id", async ({ req, account, params }) => {
  const b = await body(
    req,
    z.object({ revision: z.number().int(), name: z.string().trim().min(1).max(80).optional(), question: z.string().trim().min(3).max(160).optional(), config: ShelfConfig.optional(), questionChange: z.literal("keep").optional() }).strict(),
  );
  await rateLimit("action", account.id);
  return json(await editShelf(account.id, params[0], b));
});
add("DELETE", "shelves/:id", async ({ req, account, params }) => {
  assertSameOrigin(req);
  await deleteShelf(account.id, params[0]);
  return json({ ok: true });
});
add("GET", "shelves/:id/projection", async ({ account, params }) => json(await projection(await shelfContext(account.id, params[0]))));
add("POST", "shelves/:id/actions", async ({ req, account, params }) => {
  const r = await body(req, ActionRequest);
  await rateLimit("action", account.id);
  return json(await append(account.id, params[0], r));
});
add("POST", "shelves/:id/round", async ({ req, account, params }) => {
  const r = await body(req, RoundRequest);
  await rateLimit("action", account.id);
  return json({ round: await startRound(account.id, params[0], r) });
});
/** Public, cacheable poster of a published snapshot; the entry must be in it and no URL is ever read from the request. */
add("GET", "share/:token/artwork/:entry", ({ params }) => sharedPoster(params[0], params[1]), false);
add("POST", "shelves/:id/share/preview", async ({ req, account, params }) => {
  const options = await body(req, ShareOptions);
  await rateLimit("share", account.id);
  const { sources: _sources, ...built } = await buildPublic(account.id, params[0], options);
  return json({ ...built, enabled: publishingEnabled(), current: await ownerShare(account.id, params[0]) });
});
add("POST", "shelves/:id/share", async ({ req, account, params }) => {
  const b = await body(req, z.object({ options: ShareOptions, digest: z.string().min(10).max(100), replaceLink: z.boolean().default(false), confirmed: z.literal(true) }).strict());
  await rateLimit("share", account.id);
  return json(await publish(account.id, params[0], b.options, b.digest, b.replaceLink));
});
add("DELETE", "shelves/:id/share", async ({ req, account, params }) => {
  assertSameOrigin(req);
  await rateLimit("share", account.id);
  await revoke(account.id, params[0]);
  return json({ ok: true });
});

// --- pile templates ---------------------------------------------------------
add("POST", "shelves/:id/template/preview", async ({ req, account, params }) => {
  const { options } = await body(req, z.object({ options: TemplateOptions.nullable() }).strict(), TEMPLATE_MAX_BODY_BYTES);
  await rateLimit("share", account.id);
  return json(await previewTemplate(account.id, params[0], options));
});
add("POST", "shelves/:id/template", async ({ req, account, params }) => {
  const b = await body(req, z.object({ options: TemplateOptions, digest: z.string().min(10).max(100), confirmed: z.literal(true) }).strict(), TEMPLATE_MAX_BODY_BYTES);
  await rateLimit("share", account.id);
  return json(await publishTemplate(account.id, params[0], b.options, b.digest));
});
add("DELETE", "shelves/:id/template", async ({ req, account, params }) => {
  assertSameOrigin(req);
  await rateLimit("share", account.id);
  await withdrawTemplate(account.id, params[0]);
  return json({ ok: true });
});
/** Whether a template still is: a page left open asks before it lets anyone start. */
add(
  "GET",
  "template/:token",
  async ({ req, params }) => {
    await rateLimit("read", clientIp(req));
    const found = await publicTemplate(params[0]);
    if (!found) throw templateGone();
    return json({ version: found.version });
  },
  false,
);
add("GET", "template/:token/artwork/:image", ({ params }) => templateArt(params[0], params[1]), false);
add("POST", "template/:token/claim", async ({ req, account, params }) => {
  const c = await body(req, ClaimRequest, TEMPLATE_MAX_BODY_BYTES);
  await rateLimit("action", account.id);
  const r = await claimTemplate(account.id, params[0], c.claimId, c.version, c.actions, c.another);
  return json({ id: r.id }, r.created ? 201 : 200);
});

function match(method: string, segments: string[]): { route: Route; params: string[] } | null {
  for (const route of routes) {
    if (route.method !== method || route.pattern.length !== segments.length) continue;
    const params: string[] = [];
    let ok = true;
    for (let i = 0; i < segments.length; i++) {
      const p = route.pattern[i];
      if (p.startsWith(":")) params.push(decodeURIComponent(segments[i]));
      else if (p !== segments[i]) ok = false;
    }
    if (ok) return { route, params };
  }
  return null;
}

export async function dispatch(req: Request, segments: string[]): Promise<Response> {
  try {
    const m = match(req.method, segments);
    if (!m) throw notFound();
    const account = m.route.auth ? await requireAccount(req) : null;
    return await m.route.handler({ req, params: m.params, account });
  } catch (e) {
    if (e instanceof z.ZodError) return errorResponse(new HttpError(422, "invalid", "The request was not valid"));
    return errorResponse(e);
  }
}
