// What an imported item keeps for its owner besides a name, a subtitle and an image. Never part of a
// share or a template.

import { z } from "zod";
import { hasFeedToken } from "./feed";

export const OUTLINE_SIZE = 100;
export const OUTLINE_MAX_POINTS = 64;
const MAX_URL = 1024;
const TRACKING = /^(utm_.+|fbclid|gclid|mc_[ce]id|igshid|ref_src)$/i;

/**
 * A page anyone can open, without its tracking parameters; null for anything else, including an address
 * that looks made for one reader.
 */
export function originalLink(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 4 * MAX_URL) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password || u.port) return null;
  // Not a name on someone's own network, nor an address.
  if (!/\.[a-z][a-z0-9-]*[a-z0-9]$/i.test(u.hostname) || /\.(local|internal|lan|home|localhost)$/i.test(u.hostname)) return null;
  for (const name of [...u.searchParams.keys()]) if (TRACKING.test(name)) u.searchParams.delete(name);
  const out = u.href;
  return out.length > MAX_URL || hasFeedToken(out) ? null : out;
}

/** Each line is x, y, x, y… in a square box: the shape of a route, with nothing to say where it is. */
const Line = z.array(z.number().int().min(0).max(OUTLINE_SIZE)).min(4).refine((l) => l.length % 2 === 0, "A line is pairs of numbers");

/** An outline's line as SVG path data. */
export const outlinePath = (line: number[]) => line.map((n, i) => `${i % 2 ? "" : i ? "L" : "M"}${n}`).join(" ");

export const ItemDetails = z
  .object({
    originalUrl: z.string().refine((v) => originalLink(v) === v, "Use a public web address").optional(),
    outline: z
      .array(Line)
      .min(1)
      .refine((lines) => lines.reduce((n, l) => n + l.length / 2, 0) <= OUTLINE_MAX_POINTS, "Too many points")
      .optional(),
  })
  .strict();
export type ItemDetails = z.infer<typeof ItemDetails>;

/** Null for nothing to keep; the same details always read the same. */
export const tidyDetails = (d: ItemDetails | null | undefined): ItemDetails | null => (d?.originalUrl || d?.outline ? { ...(d.originalUrl ? { originalUrl: d.originalUrl } : {}), ...(d.outline ? { outline: d.outline } : {}) } : null);
export const sameDetails = (a: ItemDetails | null | undefined, b: ItemDetails | null | undefined) => JSON.stringify(tidyDetails(a)) === JSON.stringify(tidyDetails(b));
