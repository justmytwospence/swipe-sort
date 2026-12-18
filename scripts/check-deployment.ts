// Build-time guard for Vercel deployments. Locally (no `VERCEL`) it does nothing. On Vercel Preview
// and Production it refuses to build without a complete, safe configuration; Production also needs
// both providers and the manual SWIPESORT_RELEASE_READY=1 marker, set only after the providers have
// approved public access. Messages name settings only, never their values.
import { fileURLToPath } from "node:url";

const APPLE_APP_ID = /^[A-Z0-9]{10}\.[A-Za-z0-9][A-Za-z0-9.-]*$/;
const BROWSER_SCHEMES = new Set(["http", "https", "javascript", "data", "file", "blob", "about", "ftp"]);
const TRAKT_ID = /^[A-Za-z0-9_-]{16,128}$/;
export type Env = Record<string, string | undefined>;

const TEST_FLAGS = ["BOOKSWIPE_TEST_MODE", "BOOKSWIPE_TEST_PROVIDER", "BOOKSWIPE_TEST_TRAKT"] as const;
const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0)$/i;

const value = (env: Env, k: string) => env[k]?.trim() || "";

function parse(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function checkOrigin(raw: string): string | null {
  if (!raw) return "APP_ORIGIN is missing";
  const u = parse(raw);
  if (!u) return "APP_ORIGIN is not a URL";
  if (u.protocol !== "https:") return "APP_ORIGIN must use https";
  if (u.username || u.password) return "APP_ORIGIN must not contain credentials";
  if (u.port) return "APP_ORIGIN must use the default HTTPS port";
  if (LOOPBACK.test(u.hostname)) return "APP_ORIGIN must not be a loopback address";
  // `new URL` normalises; the raw value must already be the bare origin (no path, slash, query, fragment).
  if (raw !== u.origin) return "APP_ORIGIN must be the bare origin, without a path, trailing slash, query or fragment";
  return null;
}

function checkDatabase(name: string, raw: string, required: boolean): string | null {
  if (!raw) return required ? `${name} is missing` : null;
  const u = parse(raw);
  if (!u || !/^postgres(ql)?:$/.test(u.protocol)) return `${name} must be a postgres:// URL`;
  if (!u.hostname || LOOPBACK.test(u.hostname)) return `${name} must point at a remote database`;
  const ssl = u.searchParams.get("sslmode");
  if (!ssl || !["require", "verify-ca", "verify-full"].includes(ssl)) return `${name} must require TLS (sslmode=require)`;
  return null;
}

function checkTokenKey(raw: string): string | null {
  if (!raw) return "TOKEN_KEY is missing";
  const bytes = Buffer.from(raw, "base64");
  if (bytes.length !== 32 || bytes.toString("base64") !== raw) return "TOKEN_KEY must be 32 random bytes, base64-encoded";
  return null;
}

function checkNative(env: Env): string[] {
  const out: string[] = [];
  const ids = value(env, "APPLE_APP_IDS");
  if (ids && !ids.split(",").every((id) => APPLE_APP_ID.test(id.trim()))) out.push("APPLE_APP_IDS must be comma-separated TEAMID.bundle.id values");
  const links = value(env, "ANDROID_ASSET_LINKS");
  if (links) {
    let ok = false;
    try {
      ok = Array.isArray(JSON.parse(links));
    } catch {
      /* reported below */
    }
    if (!ok) out.push("ANDROID_ASSET_LINKS must be a JSON array");
  }
  const scheme = value(env, "NATIVE_URL_SCHEME").toLowerCase();
  if (scheme && (!/^[a-z][a-z0-9+.-]{0,31}$/.test(scheme) || BROWSER_SCHEMES.has(scheme))) out.push("NATIVE_URL_SCHEME is malformed");
  return out;
}

export function checkDeployment(env: Env): string[] {
  if (!env.VERCEL) return [];
  const target = env.VERCEL_ENV === "production" ? "production" : "preview";
  const problems: (string | null)[] = [
    checkOrigin(value(env, "APP_ORIGIN")),
    checkDatabase("DATABASE_URL", value(env, "DATABASE_URL"), true),
    checkDatabase("DATABASE_URL_UNPOOLED", value(env, "DATABASE_URL_UNPOOLED"), false),
    checkTokenKey(value(env, "TOKEN_KEY")),
  ];
  const hcId = value(env, "HARDCOVER_CLIENT_ID");
  const hcSecret = value(env, "HARDCOVER_CLIENT_SECRET");
  if (!!hcId !== !!hcSecret) problems.push("HARDCOVER_CLIENT_ID and HARDCOVER_CLIENT_SECRET must be set together");
  const trakt = value(env, "TRAKT_CLIENT_ID");
  if (trakt && !TRAKT_ID.test(trakt)) problems.push("TRAKT_CLIENT_ID is malformed");
  problems.push(...checkNative(env));
  for (const flag of TEST_FLAGS) if (env[flag]) problems.push(`${flag} must not be set on Vercel`);
  if (target === "production") {
    if (!hcId) problems.push("Production needs Hardcover: set HARDCOVER_CLIENT_ID and HARDCOVER_CLIENT_SECRET");
    if (!trakt) problems.push("Production needs Trakt: set TRAKT_CLIENT_ID");
    if (env.SWIPESORT_RELEASE_READY !== "1") problems.push("Production is not released: SWIPESORT_RELEASE_READY=1 is not set");
  }
  return problems.filter((p): p is string => !!p);
}

const direct = (import.meta as ImportMeta & { main?: boolean }).main ?? process.argv[1] === fileURLToPath(import.meta.url);
if (direct) {
  const problems = checkDeployment(process.env);
  if (problems.length) {
    console.error(`Deployment check failed (${process.env.VERCEL_ENV === "production" ? "production" : "preview"}):`);
    for (const p of problems) console.error(`- ${p}`);
    process.exit(1);
  }
  if (process.env.VERCEL) console.log(`Deployment check passed (${process.env.VERCEL_ENV ?? "preview"}).`);
}
