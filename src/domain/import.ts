// Mapped file import: the shared shape and limits of what the browser sends after column mapping.
// Only mapped cells travel: a name, an optional subtitle and an optional HTTPS image URL per row.

import { z } from "zod";
import { IMPORT_MAX_TEXT } from "./importLimits";
import { ItemDetails } from "./itemDetails";

export { IMPORT_MAX_TEXT };

/** Largest file the browser will read. */
export const IMPORT_MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Largest decompressed workbook the browser will parse. */
export const IMPORT_MAX_WORKBOOK_BYTES = 32 * 1024 * 1024;
/** Largest serialized request body `POST /api/imports` accepts (checked by the client too). */
export const IMPORT_MAX_BODY_BYTES = 4 * 1024 * 1024;
export const IMPORT_MAX_COLUMNS = 100;
export const IMPORT_MIN_ROWS = 2;
export const IMPORT_MAX_ROWS = 5000;
export const IMPORT_MAX_URL = 1024;
export const IMPORT_QUESTION = "Which do you prefer?";

/** An HTTPS URL without credentials, at most 1024 characters; returns the normalized URL or null. */
export function importImageUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s || s.length > IMPORT_MAX_URL || /\s/.test(s)) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || !u.hostname || u.username || u.password) return null;
  const out = u.toString();
  return out.length > IMPORT_MAX_URL ? null : out;
}

const Text = z.string().trim().max(IMPORT_MAX_TEXT);

const RowKey = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);

export const ImportRow = z
  .object({
    name: Text.min(1),
    subtitle: Text.optional(),
    imageUrl: z
      .string()
      .max(IMPORT_MAX_URL)
      .refine((v) => v.trim() === "" || importImageUrl(v) != null, "Use an https:// image link without a password")
      .optional(),
    details: ItemDetails.optional(),
    /** Identifies the same thing in a newer version of the file. Opaque: see `client/importIdentity.ts`. */
    key: RowKey.optional(),
  })
  .strict();
export type ImportRow = z.infer<typeof ImportRow>;
export type KeyedImportRow = ImportRow & { key: string };

/** Keys are given to every row or to none, and never twice. */
function checkKeys(rows: { key?: string }[], ctx: z.RefinementCtx) {
  const seen = new Set<string>();
  const keyed = rows.some((r) => r.key != null);
  rows.forEach((r, i) => {
    const message = keyed && r.key == null ? `Row ${i + 1} has no key.` : r.key != null && seen.has(r.key) ? `Row ${i + 1} repeats another row's key.` : null;
    if (message) ctx.addIssue({ code: "custom", message, path: ["rows", i, "key"] });
    if (r.key != null) seen.add(r.key);
  });
}

export const ImportRequest = z
  .object({
    /** Client-generated UUID; retrying the same upload returns the same pile. */
    importId: z.string().uuid(),
    name: z.string().trim().min(1).max(80),
    question: z.string().trim().min(3).max(160),
    rows: z.array(ImportRow).min(IMPORT_MIN_ROWS).max(IMPORT_MAX_ROWS),
    /** What read the file (`client/importAdapters.ts`), to offer the same reader for the next version. */
    adapter: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/).optional(),
    /** A finished season and the like: updating it needs an explicit yes. */
    historical: z.boolean().optional(),
  })
  .strict()
  .superRefine((r, ctx) => checkKeys(r.rows, ctx));
export type ImportRequest = z.infer<typeof ImportRequest>;

/** A newer version of the file for one pile. `digest` comes from the preview you agreed to. */
export const RefreshRequest = z
  .object({
    pile: z.string().uuid(),
    rows: z.array(ImportRow).min(IMPORT_MIN_ROWS).max(IMPORT_MAX_ROWS),
    /** Rows matched by hand: the stored row and the key it has from now on. */
    links: z.array(z.object({ id: z.number().int().positive(), key: RowKey }).strict()).max(IMPORT_MAX_ROWS * 2).optional(),
    /** The file may be partial: rows that aren't in it stay in the pile. */
    keepMissing: z.boolean().optional(),
    /** With `keepMissing`: the browser knows this is the same feed, so nothing in common only means it moved on. */
    sameSource: z.boolean().optional(),
    confirmHistorical: z.boolean().optional(),
    requestId: z.string().uuid().optional(),
    digest: z.string().max(100).optional(),
  })
  .strict()
  .superRefine((r, ctx) => {
    checkKeys(r.rows, ctx);
    if (r.rows.some((x) => x.key == null)) ctx.addIssue({ code: "custom", message: "Every row needs a key.", path: ["rows"] });
  });
export type RefreshRequest = z.infer<typeof RefreshRequest>;

/** A row-specific message for one mapped row, or null when it is valid. */
export function importRowError(row: { name?: unknown; subtitle?: unknown; imageUrl?: unknown }): string | null {
  const name = typeof row.name === "string" ? row.name.trim() : "";
  if (!name) return "Name is missing.";
  if (name.length > IMPORT_MAX_TEXT) return `Name is longer than ${IMPORT_MAX_TEXT} characters.`;
  if (typeof row.subtitle === "string" && row.subtitle.trim().length > IMPORT_MAX_TEXT) return `Subtitle is longer than ${IMPORT_MAX_TEXT} characters.`;
  if (typeof row.imageUrl === "string" && row.imageUrl.trim() && importImageUrl(row.imageUrl) == null) return "Image URL must be an https:// link without a password, at most 1024 characters.";
  return null;
}
