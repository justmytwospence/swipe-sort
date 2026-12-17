// Child of `bash scripts/local.sh start` (inside aac-touchid run): checks the injected settings,
// derives TOKEN_KEY from the Bitwarden key material, and serves the production build on localhost.
// Never prints a setting's value.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

const fail = (msg) => {
  console.error(`serve-local: ${msg}`);
  process.exit(1);
};

const env = process.env;
const missing = ["APP_ORIGIN", "DATABASE_URL", "HARDCOVER_CLIENT_ID", "HARDCOVER_CLIENT_SECRET", "BOOKSWIPE_KEY_MATERIAL"].filter((k) => !env[k]);
if (missing.length) fail(`missing ${missing.join(", ")}; start with: bash scripts/local.sh start`);

if (env.APP_ORIGIN !== "http://localhost:3000") fail("APP_ORIGIN must be http://localhost:3000");
for (const k of ["BOOKSWIPE_TEST_MODE", "BOOKSWIPE_TEST_PROVIDER", "BOOKSWIPE_TEST_TRAKT", "TOKEN_KEY"]) if (env[k]) fail(`${k} must not be set`);

const sock = join(homedir(), "Library", "Application Support", "Bookswipe", "run");
let dbUrl;
try {
  dbUrl = new URL(env.DATABASE_URL);
} catch {
  fail("DATABASE_URL is not a URL");
}
if (dbUrl.protocol !== "postgresql:" || dbUrl.host !== "" || dbUrl.pathname !== "/bookswipe" || dbUrl.searchParams.get("host") !== sock || dbUrl.searchParams.get("port") !== "55432") {
  fail("DATABASE_URL must point at the private SwipeSort database socket");
}

const material = env.BOOKSWIPE_KEY_MATERIAL;
if (!/^[A-Za-z0-9]{64}$/.test(material)) fail("BOOKSWIPE_KEY_MATERIAL must be 64 letters and digits (the BookswipeLocal password)");
if (/\s/.test(env.HARDCOVER_CLIENT_ID) || /\s/.test(env.HARDCOVER_CLIENT_SECRET)) fail("Hardcover client settings contain whitespace");
// Optional, public: the Trakt client ID read by local.sh from the private state directory.
if (env.TRAKT_CLIENT_ID !== undefined && !/^[A-Za-z0-9_-]{16,128}$/.test(env.TRAKT_CLIENT_ID)) fail("Invalid Trakt client ID. Copy the Client ID from your Trakt app.");

const childEnv = { ...env, NODE_ENV: "production", TOKEN_KEY: createHash("sha256").update(material, "utf8").digest("base64") };
delete childEnv.BOOKSWIPE_KEY_MATERIAL;
delete process.env.BOOKSWIPE_KEY_MATERIAL;

const next = createRequire(import.meta.url).resolve("next/dist/bin/next");
const child = spawn(process.execPath, [next, "start", "-H", "localhost", "-p", "3000"], { env: childEnv, stdio: "inherit" });

for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => child.kill(sig));
child.on("error", () => fail("could not start Next"));
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
