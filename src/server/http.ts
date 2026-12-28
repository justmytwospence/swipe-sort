import "server-only";
import type { z } from "zod";
import { db, type Queryable } from "./db";
import { sha256 } from "./crypto";
import { getConfig } from "./config";

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public extra?: Record<string, unknown>) {
    super(message);
  }
}

export const notFound = () => new HttpError(404, "not_found", "Not found");
export const unauthorized = () => new HttpError(401, "unauthorized", "Sign in to continue");

const PRIVATE_HEADERS = { "Cache-Control": "private, no-store", "Content-Type": "application/json" };

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { ...PRIVATE_HEADERS, ...headers } });
}

export function errorResponse(e: unknown): Response {
  if (e instanceof HttpError) {
    const headers: Record<string, string> = {};
    if (e.status === 429 && typeof e.extra?.retryAfter === "number") headers["Retry-After"] = String(Math.ceil(e.extra.retryAfter));
    return json({ error: e.code, message: e.message, ...e.extra }, e.status, headers);
  }
  // Never echo internals; log only the error class and message (no request data).
  console.error("[swipesort] unhandled error:", e instanceof Error ? `${e.name}: ${e.message}` : "unknown");
  return json({ error: "internal", message: "Something went wrong. Try again." }, 500);
}

export const MAX_BODY = 256 * 1024;

const tooLarge = () => new HttpError(413, "too_large", "Request is too large");

/** Read a request body as UTF-8, counting bytes as they stream in and stopping past `maxBytes`. */
async function readLimited(req: Request, maxBytes: number): Promise<string> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) (buf.set(c, at), (at += c.byteLength));
  return new TextDecoder().decode(buf);
}

/** Parse and validate a JSON write body; enforces same-origin, content type and a byte limit. */
export async function body<T extends z.ZodTypeAny>(req: Request, schema: T, maxBytes = MAX_BODY): Promise<z.infer<T>> {
  assertSameOrigin(req);
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) throw new HttpError(415, "content_type", "Expected JSON");
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > maxBytes) throw tooLarge();
  const text = await readLimited(req, maxBytes);
  let raw: unknown;
  try {
    raw = text ? JSON.parse(text) : {};
  } catch {
    throw new HttpError(422, "invalid", "Malformed JSON");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new HttpError(422, "invalid", "The request was not valid", { issues: parsed.error.issues.slice(0, 5).map((i) => ({ path: i.path.join("."), message: i.message })) });
  return parsed.data;
}

export function assertSameOrigin(req: Request) {
  const origin = req.headers.get("origin");
  const expected = getConfig().origin;
  if (origin && origin !== expected) throw new HttpError(403, "origin", "Cross-origin request refused");
  if (!origin) {
    const site = req.headers.get("sec-fetch-site");
    if (site && site !== "same-origin" && site !== "none") throw new HttpError(403, "origin", "Cross-origin request refused");
  }
}

export function cookies(req: Request): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    const raw = part.slice(i + 1).trim();
    let value = raw;
    try {
      value = decodeURIComponent(raw);
    } catch {
      /* a malformed cookie (often another app's on the same host) must not break the request */
    }
    out.set(part.slice(0, i).trim(), value);
  }
  return out;
}

export function cookieName(base: string): string {
  return getConfig().secureCookies ? `__Host-${base}` : base;
}

export function setCookie(name: string, value: string, maxAgeSec: number): string {
  const secure = getConfig().secureCookies;
  return [`${name}=${encodeURIComponent(value)}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAgeSec}`, secure ? "Secure" : ""].filter(Boolean).join("; ");
}

export function clientIp(req: Request): string {
  return (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("x-real-ip") || "local";
}

export const LIMITS = { login: 20, sync: 120, share: 20, feed: 60, action: 300, read: 600 } as const;

/** Fixed one-minute windows in Postgres, shared by every function instance. */
export async function rateLimit(kind: keyof typeof LIMITS, subject: string, q: Queryable = db()): Promise<void> {
  const now = Date.now();
  const bucket = Math.floor(now / 60_000);
  const key = sha256(`${kind}:${subject}`);
  const { rows } = await q.query<{ count: number }>(
    "INSERT INTO rate_windows(key_hash, bucket, count) VALUES ($1, $2, 1) ON CONFLICT (key_hash, bucket) DO UPDATE SET count = rate_windows.count + 1 RETURNING count",
    [key, bucket],
  );
  if (Math.random() < 0.01) await q.query("DELETE FROM rate_windows WHERE bucket < $1", [bucket - 5]);
  if (rows[0].count > LIMITS[kind]) throw new HttpError(429, "rate_limited", "Too many requests. Wait a moment and try again.", { retryAfter: (bucket + 1) * 60 - now / 1000 });
}
