import "server-only";
// A pile published for others to rank for themselves. Nothing of the creator's ranking is ever read
// here: the public payload is an allowlist of labels and opaque ids, and what ties an entry to its
// source (item keys, artwork addresses) stays in server-only columns. Shares are a separate thing.

import { randomUUID } from "node:crypto";
import { artworkUrls, copiedArt } from "./artwork";
import { getConfig } from "./config";
import { randomToken, sha256 } from "./crypto";
import { db, type Queryable } from "./db";
import { HttpError, notFound } from "./http";
import { insertImportedPile, rekey } from "./import";
import { blockedIds, coverId, publishingEnabled } from "./shares";
import { shelfContext, shelfRow, type ShelfContext } from "./shelves";
import { safeImageUrl } from "@/domain/library";
import { isMedia, MediaData, mediaKey, mediaTitle, type MediaItem } from "@/domain/media";
import { clip, guestActionsValid, labelProblems, PileTemplate, plainLine, TEMPLATE_MAX_ENTRIES, TEMPLATE_MIN_ENTRIES, TemplateOptions, type GuestAction, type TemplateEntry } from "@/domain/pile-template";
import type { Action, EntityKey } from "@/domain/types";

/** An item as the pile has it. `url` is where its artwork comes from (server only), `preview` where its owner sees it. */
type Item = { key: EntityKey; name: string; subtitle: string; url: string | null; preview: string | null };

const pad = (n: number) => String(n).padStart(2, "0");

/** The labels a share of the same unit would show, as a name and one line under it. */
function mediaLabel(item: MediaItem): { name: string; subtitle: string } {
  switch (item.unit) {
    case "season":
      return { name: mediaTitle(item), subtitle: "" };
    case "episode": {
      const code = item.seasonNumber != null && item.episodeNumber != null ? `S${pad(item.seasonNumber)}E${pad(item.episodeNumber)}` : null;
      return { name: item.title, subtitle: [item.show?.name, code].filter(Boolean).join(" · ") };
    }
    case "item":
      return { name: item.title, subtitle: item.subtitle.join(" · ") };
    default:
      return { name: item.title, subtitle: item.releaseYear != null ? String(item.releaseYear) : "" };
  }
}

/** The pile's active members, in the order they are named (never ranked), as a template may show them. */
async function activeItems(owner: string, ctx: ShelfContext, includeNonPublic: boolean): Promise<{ items: Item[]; nonPublic: number }> {
  const active = new Set(ctx.active);
  const members = ctx.entities.filter((e) => active.has(e.key));
  const item = (key: EntityKey, label: { name: string; subtitle: string }, url: string | null, preview: string | null): Item => ({ key, name: clip(label.name), subtitle: clip(label.subtitle), url, preview: url && preview });
  if (ctx.unit === "book") {
    const open = new Set(ctx.books.filter((b) => b.privacy === 1).map((b) => b.id));
    const shown = members.filter((e) => includeNonPublic || e.bookIds.every((id) => open.has(id)));
    return {
      items: shown.map((e) => {
        const url = safeImageUrl(e.covers.find((c) => c)?.url);
        return item(e.key, { name: e.name, subtitle: e.authors.slice(0, 3).join(", ") }, url, url);
      }),
      nonPublic: members.length - shown.length,
    };
  }
  const byId = new Map(ctx.items.filter(isMedia).map((i) => [i.id, i]));
  // Images from an imported file are the importer's own links: never published, as in shares.
  const urls = ctx.unit === "item" ? new Map<number, string>() : await artworkUrls(owner, members.map((e) => e.bookIds[0]));
  return { items: members.map((e) => item(e.key, mediaLabel(byId.get(e.bookIds[0])!), urls.get(e.bookIds[0]) ?? null, `/api/artwork/${e.bookIds[0]}`)), nonPublic: 0 };
}

type Version = { id: string; number: number; options: TemplateOptions; digest: string; published_at: string };

/** The latest version of the pile's template, unless it was withdrawn or never published. */
async function liveVersion(owner: string, pile: string, q: Queryable = db()): Promise<Version | null> {
  const { rows } = await q.query<Version>(
    `SELECT t.id, v.number, v.options, v.digest, v.published_at FROM pile_templates t JOIN pile_template_versions v ON v.template_id = t.id
      WHERE t.account_id = $1 AND t.shelf_id = $2 AND t.withdrawn_at IS NULL ORDER BY v.number DESC LIMIT 1`,
    [owner, pile],
  );
  return rows[0] ?? null;
}

/** What publishing would make public, but for the entry ids. Without options: the last version's, or the pile's own words. */
async function build(owner: string, pile: string, input: TemplateOptions | null) {
  const ctx = await shelfContext(owner, pile);
  const current = await liveVersion(owner, pile);
  const options = input ?? TemplateOptions.parse(current?.options ?? { title: ctx.shelf.name, question: ctx.shelf.question });
  const { items, nonPublic } = await activeItems(owner, ctx, options.includeNonPublic);
  const { rows } = await db().query<{ display_name: string | null }>("SELECT display_name FROM accounts WHERE id = $1", [owner]);
  // Only the name they chose for themselves: a Hardcover or Trakt username is never published.
  const creatorName = plainLine(rows[0]?.display_name ?? "") || null;
  const removed = new Set(options.removed);
  const shown = items.filter((i) => !removed.has(i.key)).map((i) => ({ ...i, ...options.edits[i.key] }));
  const head = { title: options.title, question: options.question, instructions: options.instructions || null, unit: ctx.unit, creator: options.showCreator ? creatorName : null };
  const digest = sha256(JSON.stringify([head, shown.map((i) => [i.key, i.name, i.subtitle, i.url])]));
  return { options, items, shown, head, digest, creatorName, current, omitted: { nonPublic, excluded: ctx.state.excluded.size } };
}

const entryOf = (id: string, i: Item): TemplateEntry => ({ id, name: i.name, subtitle: i.subtitle, art: i.url && coverId(i.url) });

export type TemplatePreview = {
  options: TemplateOptions;
  /** Every item the template could have, with the pile's own labels, for the creator to edit. */
  items: { key: EntityKey; name: string; subtitle: string }[];
  /** What anyone with the link would see. The entry ids are placeholders until it is published. */
  template: PileTemplate;
  /** Image id to an address only the creator uses. */
  art: Record<string, string>;
  digest: string;
  omitted: { nonPublic: number; excluded: number };
  creatorName: string | null;
  enabled: boolean;
  current: { version: number; publishedAt: string } | null;
};

export async function previewTemplate(owner: string, pile: string, options: TemplateOptions | null): Promise<TemplatePreview> {
  const b = await build(owner, pile, options);
  return {
    options: b.options,
    items: b.items.map(({ key, name, subtitle }) => ({ key, name, subtitle })),
    template: { ...b.head, entries: b.shown.map((i, n) => entryOf(String(n), i)) },
    art: Object.fromEntries(b.shown.flatMap((i) => (i.url && i.preview ? [[coverId(i.url), i.preview]] : []))),
    digest: b.digest,
    omitted: b.omitted,
    creatorName: b.creatorName,
    enabled: publishingEnabled(),
    current: b.current && { version: b.current.number, publishedAt: new Date(b.current.published_at).toISOString() },
  };
}

/** `url` is null when a new version went to the link people already have. */
export type TemplatePublished = { url: string | null; version: number };

/**
 * Publish the preview its creator approved, as a new version of the pile's template or a new template
 * when there is none. Items keep the entry ids earlier versions gave them. Entries are stored in the
 * order of their random ids, which says nothing about them.
 */
export async function publishTemplate(owner: string, pile: string, options: TemplateOptions, digest: string): Promise<TemplatePublished> {
  if (!publishingEnabled()) throw new HttpError(403, "publishing_disabled", "Templates are not available until a copyright contact is configured.");
  const b = await build(owner, pile, options);
  if (b.digest !== digest) throw new HttpError(409, "stale_preview", "The pile changed since you previewed it. Review the preview again.");
  if (b.shown.length < TEMPLATE_MIN_ENTRIES || b.shown.length > TEMPLATE_MAX_ENTRIES) throw new HttpError(422, "template_size", `A template needs ${TEMPLATE_MIN_ENTRIES} to ${TEMPLATE_MAX_ENTRIES} items.`);
  if ([...labelProblems(b.shown).values()].includes("missing")) throw new HttpError(422, "missing_label", "Every item needs a name.");
  return db().transaction(async (tx) => {
    await shelfRow(owner, pile, tx, true);
    const live = await liveVersion(owner, pile, tx);
    // The same publish again (a retry, a double click) is not another version.
    if (live?.digest === digest) return { url: null, version: live.number };
    const templateId = live?.id ?? randomUUID();
    const token = live ? null : randomToken();
    if (token) await tx.query("INSERT INTO pile_templates(id, account_id, shelf_id, digest) VALUES ($1, $2, $3, $4)", [templateId, owner, pile, sha256(token)]);
    const { rows } = await tx.query<{ sources: Record<string, EntityKey> }>("SELECT sources FROM pile_template_versions WHERE template_id = $1 ORDER BY number", [templateId]);
    const known = new Map(rows.flatMap((r) => Object.entries(r.sources)).map(([id, key]) => [key, id]));
    const placed = b.shown.map((i) => ({ id: known.get(i.key) ?? randomToken(9), item: i })).sort((x, y) => (x.id < y.id ? -1 : 1));
    const payload = PileTemplate.parse({ ...b.head, entries: placed.map((p) => entryOf(p.id, p.item)) });
    const artwork = Object.fromEntries(placed.flatMap(({ item: { url } }) => (url ? [[coverId(url), url]] : [])));
    const version = (live?.number ?? 0) + 1;
    await tx.query("INSERT INTO pile_template_versions(template_id, number, payload, artwork, sources, options, digest) VALUES ($1, $2, $3, $4, $5, $6, $7)", [
      templateId,
      version,
      JSON.stringify(payload),
      Object.keys(artwork).length ? JSON.stringify(artwork) : null,
      JSON.stringify(Object.fromEntries(placed.map((p) => [p.id, p.item.key]))),
      JSON.stringify(b.options),
      digest,
    ]);
    return { url: token && `${getConfig().origin}/t/${token}`, version };
  });
}

/** The link stops working for good: publishing the pile again makes another one. Saved piles stay. */
export async function withdrawTemplate(owner: string, pile: string): Promise<void> {
  await shelfRow(owner, pile);
  await db().query("UPDATE pile_templates SET withdrawn_at = now() WHERE account_id = $1 AND shelf_id = $2 AND withdrawn_at IS NULL", [owner, pile]);
}

// ---------------------------------------------------------------------------
// By link

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** The template behind a link at its latest version. Unknown, withdrawn and deleted ones are the same null. */
export async function publicTemplate(token: string): Promise<{ version: number; template: PileTemplate } | null> {
  if (!TOKEN.test(token)) return null;
  const { rows } = await db().query<{ number: number; payload: PileTemplate }>(
    `SELECT v.number, v.payload FROM pile_templates t JOIN pile_template_versions v ON v.template_id = t.id
      WHERE t.digest = $1 AND t.withdrawn_at IS NULL ORDER BY v.number DESC LIMIT 1`,
    [sha256(token)],
  );
  if (!rows[0]) return null;
  const { number, payload } = rows[0];
  const blocked = await blockedIds([...new Set(payload.entries.flatMap((e) => e.art ?? []))]);
  return { version: number, template: { ...payload, entries: payload.entries.map((e) => (e.art && blocked.has(e.art) ? { ...e, art: null } : e)) } };
}

/**
 * GET /api/template/:token/artwork/:image. Only an image some version of this template lists (someone may
 * be part way through an earlier one), at the address stored with it, and not blocked. Else the same 404.
 */
export async function templateArt(token: string, imageId: string): Promise<Response> {
  if (!TOKEN.test(token) || !/^[A-Za-z0-9_-]{32}$/.test(imageId)) throw notFound();
  const digest = sha256(token);
  const { rows } = await db().query<{ url: string }>(
    `SELECT v.artwork->>$2::text AS url FROM pile_templates t JOIN pile_template_versions v ON v.template_id = t.id
      WHERE t.digest = $1 AND t.withdrawn_at IS NULL AND v.artwork->>$2::text IS NOT NULL LIMIT 1`,
    [digest, imageId],
  );
  if (!rows[0] || (await blockedIds([imageId])).size) throw notFound();
  return copiedArt(rows[0].url, { rateSubject: `template:${digest}`, cacheControl: "public, max-age=86400" });
}

export const templateGone = () => new HttpError(410, "template_withdrawn", "This template isn't available any more. Whoever made it withdrew it.");
const alreadySaved = (pile: string) => new HttpError(409, "already_saved", "You already saved a ranking of this template.", { pile });

/** The pile this account saved from this version, if it still has one. */
export async function savedPile(account: string, token: string, version: number): Promise<string | null> {
  const { rows } = await db().query<{ shelf_id: string }>(
    `SELECT c.shelf_id FROM pile_template_claims c JOIN pile_templates t ON t.id = c.template_id
      WHERE c.account_id = $1 AND t.digest = $2 AND c.version = $3 ORDER BY c.created_at LIMIT 1`,
    [account, sha256(token), version],
  );
  return rows[0]?.shelf_id ?? null;
}

/**
 * Save a guest's ranking as a private, frozen pile of their own, all in one transaction. Everything the
 * browser sends is checked against the version it says it ranked. Repeating a claim returns the same
 * pile; a second ranking of a version makes a second pile only when asked for with `another`.
 */
export async function claimTemplate(account: string, token: string, claimId: string, version: number, actions: GuestAction[], another = false): Promise<{ id: string; created: boolean }> {
  return db().transaction(async (tx) => {
    // One claim at a time per account, so two tabs can't both be the first.
    await tx.query("SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE", [account]);
    const { rows: made } = await tx.query<{ account_id: string; shelf_id: string; actions: number }>("SELECT account_id, shelf_id, actions FROM pile_template_claims WHERE id = $1", [claimId]);
    if (made[0]) {
      if (made[0].account_id !== account) throw new HttpError(409, "claim_conflict", "This ranking was already saved to another account.");
      // The first save's answer was lost and more was ranked since: say so rather than drop it.
      if (made[0].actions !== actions.length) throw alreadySaved(made[0].shelf_id);
      return { id: made[0].shelf_id, created: false };
    }
    const { rows } = await tx.query<{ id: string; payload: PileTemplate | null; artwork: Record<string, string> | null }>(
      `SELECT t.id, v.payload, v.artwork FROM pile_templates t LEFT JOIN pile_template_versions v ON v.template_id = t.id AND v.number = $2
        WHERE t.digest = $1 AND t.withdrawn_at IS NULL FOR SHARE OF t`,
      [TOKEN.test(token) ? sha256(token) : "", version],
    );
    if (!rows[0]) throw templateGone();
    const { id: templateId, payload, artwork } = rows[0];
    if (!payload || !guestActionsValid(actions, new Set(payload.entries.map((e) => e.id)))) throw new HttpError(422, "invalid_ranking", "This ranking doesn't match the template, so it couldn't be saved.");
    if (!another) {
      const { rows: saved } = await tx.query<{ shelf_id: string }>("SELECT shelf_id FROM pile_template_claims WHERE account_id = $1 AND template_id = $2 AND version = $3 ORDER BY created_at LIMIT 1", [account, templateId, version]);
      if (saved[0]) throw alreadySaved(saved[0].shelf_id);
    }

    const blocked = await blockedIds(Object.keys(artwork ?? {}), tx);
    const importId = randomUUID();
    await tx.query("INSERT INTO imports(id, account_id) VALUES ($1, $2)", [importId, account]);
    const { id, ids } = await insertImportedPile(tx, account, {
      importId,
      name: payload.title,
      question: payload.question,
      rows: payload.entries.map((e, i) => ({
        key: `${importId}:${i}`,
        data: MediaData.parse({ title: e.name, subtitle: e.subtitle ? [e.subtitle] : [], artwork: e.art && !blocked.has(e.art) ? artwork?.[e.art] ?? null : null }),
      })),
    });
    const keys = new Map(payload.entries.map((e, i) => [e.id, mediaKey(ids[i])]));
    if (actions.length)
      await tx.query("INSERT INTO events(account_id, shelf_id, seq, action_id, payload) SELECT $1, $2, u.seq, u.id, u.payload FROM unnest($3::int[], $4::uuid[], $5::jsonb[]) AS u(seq, id, payload)", [
        account,
        id,
        actions.map((_, i) => i + 1),
        actions.map(() => randomUUID()),
        actions.map((a) => JSON.stringify(rekey(a satisfies Action, keys))),
      ]);
    await tx.query("UPDATE shelves SET revision = $2, next_seq = $2 + 1 WHERE id = $1", [id, actions.length]);
    await tx.query("INSERT INTO pile_template_claims(id, account_id, template_id, version, shelf_id, actions) VALUES ($1, $2, $3, $4, $5, $6)", [claimId, account, templateId, version, id, actions.length]);
    return { id, created: true };
  });
}
