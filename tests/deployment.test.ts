// The Vercel build guard: a no-op locally, strict on Preview and stricter on Production.
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { checkDeployment, type Env } from "../scripts/check-deployment";

const KEY = Buffer.alloc(32, 7).toString("base64");
const SECRETS = ["hunter2-db-password", "hardcover-secret-value", KEY];
const preview = (over: Record<string, string | undefined> = {}): Env => ({
  VERCEL: "1",
  VERCEL_ENV: "preview",
  APP_ORIGIN: "https://swipesort-staging.example.app",
  DATABASE_URL: "postgresql://app:hunter2-db-password@ep-x-pooler.us-east-1.aws.neon.tech/db?sslmode=require",
  DATABASE_URL_UNPOOLED: "postgresql://app:hunter2-db-password@ep-x.us-east-1.aws.neon.tech/db?sslmode=require",
  TOKEN_KEY: KEY,
  ...over,
});
const providers = { HARDCOVER_CLIENT_ID: "hc-client", HARDCOVER_CLIENT_SECRET: "hardcover-secret-value", TRAKT_CLIENT_ID: "AbCdEfGh_ijKLmnop-1234567890" };
const production = (over: Record<string, string | undefined> = {}) => preview({ VERCEL_ENV: "production", ...providers, SWIPESORT_RELEASE_READY: "1", ...over });

describe("checkDeployment", () => {
  it("does nothing outside Vercel", () => {
    expect(checkDeployment({ APP_ORIGIN: "http://localhost:3000" })).toEqual([]);
  });

  it("accepts a complete preview without providers", () => {
    expect(checkDeployment(preview())).toEqual([]);
  });

  it("requires Hardcover settings in pairs and a well-formed Trakt ID", () => {
    expect(checkDeployment(preview({ HARDCOVER_CLIENT_ID: "x" }))).toEqual(["HARDCOVER_CLIENT_ID and HARDCOVER_CLIENT_SECRET must be set together"]);
    expect(checkDeployment(preview({ TRAKT_CLIENT_ID: "has space in it 1234" }))).toEqual(["TRAKT_CLIENT_ID is malformed"]);
    expect(checkDeployment(preview(providers))).toEqual([]);
  });

  it("accepts well-formed native settings and flags malformed ones, naming settings only", () => {
    const good = { APPLE_APP_IDS: "ABCDE12345.net.swipesort.app,ABCDE12345.net.swipesort.app.staging", ANDROID_ASSET_LINKS: "[]", NATIVE_URL_SCHEME: "swipesort-staging" };
    expect(checkDeployment(preview(good))).toEqual([]);
    expect(checkDeployment(preview({ APPLE_APP_IDS: "nope" }))).toEqual(["APPLE_APP_IDS must be comma-separated TEAMID.bundle.id values"]);
    expect(checkDeployment(preview({ ANDROID_ASSET_LINKS: "{" }))).toEqual(["ANDROID_ASSET_LINKS must be a JSON array"]);
    expect(checkDeployment(preview({ ANDROID_ASSET_LINKS: "{}" }))).toEqual(["ANDROID_ASSET_LINKS must be a JSON array"]);
    expect(checkDeployment(preview({ NATIVE_URL_SCHEME: "https" }))).toEqual(["NATIVE_URL_SCHEME is malformed"]);
  });

  it("rejects missing or malformed keys", () => {
    expect(checkDeployment(preview({ TOKEN_KEY: undefined }))).toContain("TOKEN_KEY is missing");
    expect(checkDeployment(preview({ TOKEN_KEY: Buffer.alloc(16).toString("base64") }))).toContain("TOKEN_KEY must be 32 random bytes, base64-encoded");
    expect(checkDeployment(preview({ TOKEN_KEY: KEY.replace(/=$/, "") }))).toContain("TOKEN_KEY must be 32 random bytes, base64-encoded");
  });

  it("requires a remote TLS database", () => {
    expect(checkDeployment(preview({ DATABASE_URL: undefined }))).toContain("DATABASE_URL is missing");
    expect(checkDeployment(preview({ DATABASE_URL: "postgresql://u:p@db.example.com/db" }))).toContain("DATABASE_URL must require TLS (sslmode=require)");
    expect(checkDeployment(preview({ DATABASE_URL: "postgresql://u:p@localhost/db?sslmode=require" }))).toContain("DATABASE_URL must point at a remote database");
    expect(checkDeployment(preview({ DATABASE_URL_UNPOOLED: "mysql://u:p@db.example.com/db" }))).toContain("DATABASE_URL_UNPOOLED must be a postgres:// URL");
    expect(checkDeployment(preview({ DATABASE_URL: "not a url" }))).toContain("DATABASE_URL must be a postgres:// URL");
  });

  it("requires a bare HTTPS origin", () => {
    const bad: [string | undefined, string][] = [
      [undefined, "APP_ORIGIN is missing"],
      ["swipesort", "APP_ORIGIN is not a URL"],
      ["http://swipesort.example.app", "APP_ORIGIN must use https"],
      ["https://localhost", "APP_ORIGIN must not be a loopback address"],
      ["https://user:pw@swipesort.example.app", "APP_ORIGIN must not contain credentials"],
      ["https://swipesort.example.app:8443", "APP_ORIGIN must use the default HTTPS port"],
      ["https://swipesort.example.app/", "APP_ORIGIN must be the bare origin, without a path, trailing slash, query or fragment"],
      ["https://swipesort.example.app/app", "APP_ORIGIN must be the bare origin, without a path, trailing slash, query or fragment"],
      ["https://swipesort.example.app?x=1", "APP_ORIGIN must be the bare origin, without a path, trailing slash, query or fragment"],
      ["https://swipesort.example.app#x", "APP_ORIGIN must be the bare origin, without a path, trailing slash, query or fragment"],
    ];
    for (const [origin, message] of bad) expect(checkDeployment(preview({ APP_ORIGIN: origin }))).toEqual([message]);
  });

  it("refuses the test stubs", () => {
    for (const flag of ["BOOKSWIPE_TEST_MODE", "BOOKSWIPE_TEST_PROVIDER", "BOOKSWIPE_TEST_TRAKT"]) {
      expect(checkDeployment(preview({ [flag]: "1" }))).toEqual([`${flag} must not be set on Vercel`]);
    }
  });

  it("needs both providers and the release marker in production", () => {
    expect(checkDeployment(production())).toEqual([]);
    expect(checkDeployment(production({ HARDCOVER_CLIENT_ID: undefined, HARDCOVER_CLIENT_SECRET: undefined }))).toEqual(["Production needs Hardcover: set HARDCOVER_CLIENT_ID and HARDCOVER_CLIENT_SECRET"]);
    expect(checkDeployment(production({ TRAKT_CLIENT_ID: undefined }))).toEqual(["Production needs Trakt: set TRAKT_CLIENT_ID"]);
    expect(checkDeployment(production({ SWIPESORT_RELEASE_READY: undefined }))).toEqual(["Production is not released: SWIPESORT_RELEASE_READY=1 is not set"]);
    expect(checkDeployment(production({ SWIPESORT_RELEASE_READY: "true" }))).toEqual(["Production is not released: SWIPESORT_RELEASE_READY=1 is not set"]);
  });

  it("never echoes setting values", () => {
    const messages = checkDeployment(
      production({ DATABASE_URL: "postgresql://u:hunter2-db-password@localhost/db", HARDCOVER_CLIENT_ID: undefined, TOKEN_KEY: `${KEY}x`, SWIPESORT_RELEASE_READY: undefined }),
    ).join("\n");
    for (const s of SECRETS) expect(messages).not.toContain(s);
  });
});

describe("check-deployment entrypoint", () => {
  const run = (env: Env) =>
    spawnSync(process.execPath, ["--import", "tsx", "scripts/check-deployment.ts"], { env: { NODE_ENV: "production", PATH: process.env.PATH, ...env }, encoding: "utf8" });

  it("exits 0 locally and prints nothing", () => {
    const r = run({});
    expect(r.status).toBe(0);
    expect(r.stdout + r.stderr).toBe("");
  });

  it("fails closed for an unconfigured production build without printing values", () => {
    const r = run({ VERCEL: "1", VERCEL_ENV: "production", DATABASE_URL: "postgresql://u:hunter2-db-password@localhost/db" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("Deployment check failed (production)");
    expect(r.stderr).toContain("APP_ORIGIN is missing");
    expect(r.stderr).not.toContain("hunter2");
  });

  it("passes a complete preview", () => {
    const r = run(preview());
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Deployment check passed (preview)");
  });
});
