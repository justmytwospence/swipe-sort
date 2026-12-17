// Mapped file import: the shared shape and limits of what the browser sends after column mapping.
// Only mapped cells travel: a name, an optional subtitle and an optional HTTPS image URL per row.

import { z } from "zod";

/** Largest file the browser will read. */
export const IMPORT_MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Largest decompressed workbook the browser will parse. */
export const IMPORT_MAX_WORKBOOK_BYTES = 32 * 1024 * 1024;
/** Largest serialized request body `POST /api/imports` accepts (checked by the client too). */
export const IMPORT_MAX_BODY_BYTES = 4 * 1024 * 1024;
export const IMPORT_MAX_COLUMNS = 100;
export const IMPORT_MIN_ROWS = 2;
export const IMPORT_MAX_ROWS = 5000;
export const IMPORT_MAX_TEXT = 200;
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

export const ImportRow = z
  .object({
    name: Text.min(1),
    subtitle: Text.optional(),
    imageUrl: z
      .string()
      .max(IMPORT_MAX_URL)
      .refine((v) => v.trim() === "" || importImageUrl(v) != null, "Use an https:// image link without a password")
      .optional(),
  })
  .strict();
export type ImportRow = z.infer<typeof ImportRow>;

export const ImportRequest = z
  .object({
    /** Client-generated UUID; retrying the same upload returns the same pile. */
    importId: z.string().uuid(),
    name: z.string().trim().min(1).max(80),
    question: z.string().trim().min(3).max(160),
    rows: z.array(ImportRow).min(IMPORT_MIN_ROWS).max(IMPORT_MAX_ROWS),
  })
  .strict();
export type ImportRequest = z.infer<typeof ImportRequest>;

/** A row-specific message for one mapped row, or null when it is valid. */
export function importRowError(row: { name?: unknown; subtitle?: unknown; imageUrl?: unknown }): string | null {
  const name = typeof row.name === "string" ? row.name.trim() : "";
  if (!name) return "Name is missing.";
  if (name.length > IMPORT_MAX_TEXT) return `Name is longer than ${IMPORT_MAX_TEXT} characters.`;
  if (typeof row.subtitle === "string" && row.subtitle.trim().length > IMPORT_MAX_TEXT) return `Subtitle is longer than ${IMPORT_MAX_TEXT} characters.`;
  if (typeof row.imageUrl === "string" && row.imageUrl.trim() && importImageUrl(row.imageUrl) == null) return "Image URL must be an https:// link without a password, at most 1024 characters.";
  return null;
}
