import "server-only";
import { z } from "zod";
import { beginLink, beginLogin, completeLogin, deleteAccount, describeAccount, logout, openLinkTicket, redeemHandoff, requireAccount, setDisplayName, setHandedness, unlinkProvider, type Account } from "./auth";
import { finishPasskey, PasskeyResponse, passkeyOptions, removePasskey } from "./passkeys";
import { append, startRound } from "./actions";
import { assertSameOrigin, body, errorResponse, HttpError, json, notFound, rateLimit } from "./http";
import { libraryPage, loadLists, mediaPage, setOverrides } from "./library";
import { createImport } from "./import";
import { buildPublic, ownerShare, publish, publishingEnabled, revoke, sharedPoster } from "./shares";
import { createShelf, deleteShelf, editShelf, listShelves, loadShelf, projection, shelfContext } from "./shelves";
import { startSync, syncPage, syncStatus } from "./sync";
import { startTraktSync, traktConnection, traktSyncPage, traktSyncStatus } from "./trakt-sync";
import { TraktReconnectError } from "./trakt-auth";
import { serveArtwork } from "./trakt-images";
import { ActionRequest, CLASSIFICATIONS, FORMS, RoundRequest, ShareOptions, ShelfConfig, ShelfInput } from "@/domain/types";
import { IMPORT_MAX_BODY_BYTES, ImportRequest } from "@/domain/import";
import { MEDIA_UNITS } from "@/domain/media";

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
/** Hardcover sync for an account without a Hardcover connection: a clean, empty status. */
const notConnected = (account: Account) => ({ run: null, done: true, lastSyncedAt: account.last_synced_at, connected: false });
add("GET", "sync", async ({ account }) => json(account.hardcover_connected ? await syncStatus(account.id) : notConnected(account)));
add("POST", "sync", async ({ req, account }) => {
  const { action } = await body(req, z.object({ action: z.enum(["start", "continue"]) }).strict());
  if (!account.hardcover_connected || account.hardcover_user_id == null) return json(notConnected(account));
  await rateLimit("sync", account.id);
  if (action === "start") await startSync(account.id);
  return json(await syncPage(account.id, account.hardcover_user_id));
});
/** Trakt sync mirrors `/sync`; it never runs before Trakt is explicitly connected. */
const traktNotConnected = (lastSyncedAt: string | null) => ({ run: null, done: true, lastSyncedAt, connected: false });
add("GET", "sync/trakt", async ({ account }) => {
  const c = await traktConnection(account.id);
  return json(c?.connected ? await traktSyncStatus(account.id) : traktNotConnected(c?.lastSyncedAt ?? null));
});
add("POST", "sync/trakt", async ({ req, account }) => {
  const { action } = await body(req, z.object({ action: z.enum(["start", "continue"]) }).strict());
  const c = await traktConnection(account.id);
  if (!c?.connected) return json(traktNotConnected(c?.lastSyncedAt ?? null));
  if (c.lost) throw new TraktReconnectError();
  await rateLimit("sync", `trakt:${account.id}`);
  if (action === "start") await startTraktSync(account.id);
  return json(await traktSyncPage(account.id));
});
/** Owner-only cached Trakt artwork for one media row; never accepts a URL. 404 means "use the typeset cover". */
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
