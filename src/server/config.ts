import "server-only";
import { openSources } from "@/domain/gates";

/** Hardcover endpoints (the real service, or the loopback test stub). */
export type Provider = {
  issuer: string;
  authorize: string;
  token: string;
  revoke: string;
  graphql: string;
  insecure: boolean;
};

/** Trakt endpoints (the real service, or the loopback test stub). */
export type TraktEndpoints = {
  authorize: string;
  token: string;
  revoke: string;
  /** API base without a trailing slash, e.g. https://api.trakt.tv */
  api: string;
  insecure: boolean;
};

export type Config = {
  origin: string;
  /** Hardcover OAuth client; null when this deployment has no Hardcover app configured. */
  hardcover: { clientId: string; clientSecret: string } | null;
  /** Trakt public PKCE client; null when Trakt is not configured. */
  trakt: { clientId: string } | null;
  /** Last.fm API key; null unless the right to use it is confirmed too (README, Last.fm). */
  lastfm: { apiKey: string } | null;
  tokenKey: Buffer;
  takedownEmail: string | null;
  provider: Provider;
  traktApi: TraktEndpoints;
  secureCookies: boolean;
  /** URL scheme the native apps register; the system browser returns to `<scheme>://auth`. */
  nativeScheme: string;
};

/** Safe, public flags: which sign-in providers this deployment offers. */
export type Availability = { hardcover: boolean; trakt: boolean };

export class ConfigError extends Error {}

export const SCOPES = "read:me:content read:library read:lists read:catalog:data";
export const USER_AGENT = "SwipeSort/0.1 (+https://github.com/justmytwospence/swipe-sort)";

const HARDCOVER: Provider = {
  issuer: "https://api.hardcover.app",
  authorize: "https://hardcover.app/oauth2/authorize",
  token: "https://api.hardcover.app/oauth2/token",
  revoke: "https://api.hardcover.app/oauth2/revoke",
  graphql: "https://api.hardcover.app/v1/graphql",
  insecure: false,
};

const TRAKT: TraktEndpoints = {
  authorize: "https://auth.trakt.tv/oauth/authorize",
  token: "https://auth.trakt.tv/oauth/token",
  revoke: "https://auth.trakt.tv/oauth/revoke",
  api: "https://api.trakt.tv",
  insecure: false,
};

/**
 * Test-only overrides for `pnpm test:app`: development mode, explicit flag, loopback host.
 * Refused anywhere else so a misconfigured deployment can never talk to a fake provider.
 */
function testOverride(env: NodeJS.ProcessEnv, name: "BOOKSWIPE_TEST_PROVIDER" | "BOOKSWIPE_TEST_TRAKT"): string | null {
  const override = env[name];
  if (!override) return null;
  let u: URL;
  try {
    u = new URL(override);
  } catch {
    throw new ConfigError(`${name} is not a URL`);
  }
  const loopback = u.hostname === "127.0.0.1" || u.hostname === "localhost";
  if (env.NODE_ENV !== "development" || env.BOOKSWIPE_TEST_MODE !== "1" || !loopback) {
    throw new ConfigError(`${name} is only allowed in development test mode on a loopback address`);
  }
  return u.origin;
}

function providerFor(env: NodeJS.ProcessEnv): Provider {
  const base = testOverride(env, "BOOKSWIPE_TEST_PROVIDER");
  if (!base) return HARDCOVER;
  return { issuer: base, authorize: `${base}/oauth2/authorize`, token: `${base}/oauth2/token`, revoke: `${base}/oauth2/revoke`, graphql: `${base}/v1/graphql`, insecure: true };
}

function traktFor(env: NodeJS.ProcessEnv): TraktEndpoints {
  const base = testOverride(env, "BOOKSWIPE_TEST_TRAKT");
  if (!base) return TRAKT;
  return { authorize: `${base}/oauth/authorize`, token: `${base}/oauth/token`, revoke: `${base}/oauth/revoke`, api: base, insecure: true };
}

const value = (env: NodeJS.ProcessEnv, k: string) => env[k]?.trim() || "";

const BROWSER_SCHEMES = new Set(["http", "https", "javascript", "data", "file", "blob", "about", "ftp"]);

/** `swipesort` in production, `swipesort-staging` on staging (chosen by APP_ORIGIN); NATIVE_URL_SCHEME overrides. */
function nativeSchemeFor(env: NodeJS.ProcessEnv, origin: string): string {
  const override = value(env, "NATIVE_URL_SCHEME").toLowerCase();
  if (override) {
    if (!/^[a-z][a-z0-9+.-]{0,31}$/.test(override) || BROWSER_SCHEMES.has(override)) throw new ConfigError("NATIVE_URL_SCHEME is malformed");
    return override;
  }
  return new URL(origin).hostname.startsWith("staging.") ? "swipesort-staging" : "swipesort";
}

let cached: Config | null = null;

export function getConfig(env: NodeJS.ProcessEnv = process.env): Config {
  if (cached && env === process.env) return cached;
  const missing = ["APP_ORIGIN", "TOKEN_KEY"].filter((k) => !env[k]);
  if (missing.length) throw new ConfigError(`Missing server settings: ${missing.join(", ")}`);
  const origin = new URL(env.APP_ORIGIN!).origin;
  const tokenKey = Buffer.from(env.TOKEN_KEY!, "base64");
  if (tokenKey.length !== 32) throw new ConfigError("TOKEN_KEY must be 32 bytes, base64-encoded");
  const hcId = value(env, "HARDCOVER_CLIENT_ID");
  const hcSecret = value(env, "HARDCOVER_CLIENT_SECRET");
  if (!!hcId !== !!hcSecret) throw new ConfigError("HARDCOVER_CLIENT_ID and HARDCOVER_CLIENT_SECRET must be set together");
  const traktId = value(env, "TRAKT_CLIENT_ID");
  if (traktId && !/^[A-Za-z0-9_-]{16,128}$/.test(traktId)) throw new ConfigError("TRAKT_CLIENT_ID is malformed");
  const cfg: Config = {
    origin,
    hardcover: hcId ? { clientId: hcId, clientSecret: hcSecret } : null,
    trakt: traktId ? { clientId: traktId } : null,
    lastfm: openSources(env).includes("lastfm") ? { apiKey: value(env, "LASTFM_API_KEY") } : null,
    tokenKey,
    takedownEmail: env.TAKEDOWN_EMAIL?.trim() || null,
    provider: providerFor(env),
    traktApi: traktFor(env),
    secureCookies: origin.startsWith("https://"),
    nativeScheme: nativeSchemeFor(env, origin),
  };
  if (env === process.env) cached = cfg;
  return cfg;
}

export function resetConfigCache() {
  cached = null;
}

/** Which providers can be offered. Never throws: a misconfigured server offers none. */
export function availability(): Availability {
  try {
    const cfg = getConfig();
    return { hardcover: !!cfg.hardcover, trakt: !!cfg.trakt };
  } catch {
    return { hardcover: false, trakt: false };
  }
}

/** The RP ID for passkeys: the configured hostname. */
export const rpId = (cfg: Config) => new URL(cfg.origin).hostname;

export const redirectUri = (cfg: Config) => `${cfg.origin}/api/auth/callback`;
export const traktRedirectUri = (cfg: Config) => `${cfg.origin}/api/auth/trakt/callback`;
