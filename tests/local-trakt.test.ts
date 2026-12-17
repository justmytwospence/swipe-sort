// The Mac launcher's Trakt client ID checks, at their real boundaries: the shell validator that
// scripts/local.sh sources (scripts/trakt-client-id.sh) and the Node check in scripts/serve-local.mjs.
// Synthetic IDs and temporary directories only: no server starts, no vault, no real state directory.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPTS = resolve(__dirname, "..", "scripts");
const HELPER = join(SCRIPTS, "trakt-client-id.sh");
const SERVE = join(SCRIPTS, "serve-local.mjs");
const INVALID = "Invalid Trakt client ID. Copy the Client ID from your Trakt app.";

// Synthetic: the shape of a current Trakt Client ID (mixed case, 43 characters) and the legacy 64 hex.
const MIXED = "Zq3_Lm9-Xv2Pk7Rt4Wb8Nc1Hd6Fg0Js5Ya2Ue9Io3Kp";
const LEGACY = "0123456789abcdef".repeat(4);

let tmp: string;
let root: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "swipesort-trakt-"));
  root = join(tmp, "state");
  mkdirSync(root, { mode: 0o700 });
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

/** Source the launcher's validator with `$root` pointing at a temporary directory, then report the export. */
function shell() {
  const script = `set -euo pipefail
root="$1"
. "$2"
trakt_client_id
printf 'EXPORTED=%s\\n' "\${TRAKT_CLIENT_ID-<unset>}"`;
  const r = spawnSync("bash", ["-c", script, "bash", root, HELPER], { env: { PATH: "/usr/bin:/bin", HOME: tmp, LANG: "en_US.UTF-8" } as unknown as NodeJS.ProcessEnv, encoding: "utf8" });
  const exported = /^EXPORTED=(.*)$/m.exec(r.stdout)?.[1];
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, exported };
}
const idFile = () => join(root, "trakt-client-id");
const put = (contents: string | Buffer) => writeFileSync(idFile(), contents, { mode: 0o600 });

describe("scripts/local.sh: Trakt client ID file", () => {
  it("local.sh sources the shared validator and calls it before starting", () => {
    const src = readFileSync(join(SCRIPTS, "local.sh"), "utf8");
    expect(src).toMatch(/^\. scripts\/trakt-client-id\.sh$/m);
    expect(src).not.toMatch(/trakt_client_id\(\) \{/);
    expect(src).not.toMatch(/\[0-9a-f\]\{64\}/);
    const start = src.slice(src.indexOf("start() {"));
    expect(start.indexOf("trakt_client_id")).toBeGreaterThan(-1);
    expect(start.indexOf("trakt_client_id")).toBeLessThan(start.indexOf("exec aac-touchid"));
    expect(spawnSync("bash", ["-n", join(SCRIPTS, "local.sh")]).status).toBe(0);
    expect(spawnSync("bash", ["-n", HELPER]).status).toBe(0);
  });

  it("leaves Trakt off without a file", () => {
    const r = shell();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/Trakt sign-in: off/);
    expect(r.exported).toBe("<unset>");
  });

  it("accepts a mixed-case 43-character ID exactly, with LF, CRLF or no line ending", () => {
    for (const ending of ["\n", "\r\n", ""]) {
      put(MIXED + ending);
      const r = shell();
      expect(r.status).toBe(0);
      expect(r.stdout).toMatch(/Trakt sign-in: on/);
      expect(r.exported).toBe(MIXED);
      // The value is exported, never printed.
      expect(r.stdout.replace(/^EXPORTED=.*$/m, "")).not.toContain(MIXED);
    }
  });

  it("still accepts a legacy 64-character hex ID, and reads only the first line", () => {
    put(`${LEGACY}\n`);
    expect(shell().exported).toBe(LEGACY);
    put(`${MIXED}\nsecond line\n`);
    expect(shell().exported).toBe(MIXED);
  });

  it("rejects an empty file, whitespace, invalid characters and lengths outside 16 to 128, without echoing the value", () => {
    const bad = [
      "",
      "\n",
      ` ${MIXED}\n`,
      `${MIXED} \n`,
      `${MIXED.slice(0, 20)} ${MIXED.slice(20)}\n`,
      `${MIXED.slice(0, 20)}\t${MIXED.slice(20)}\n`,
      `${MIXED}!\n`,
      `${MIXED}.x\n`,
      `${MIXED.slice(0, 30)}/${MIXED.slice(31)}\n`,
      `${MIXED.slice(0, 30)}é${MIXED.slice(31)}\n`,
      `${"a".repeat(15)}\n`,
      `${"a".repeat(129)}\n`,
    ];
    for (const contents of bad) {
      put(contents);
      const r = shell();
      expect(r.status, JSON.stringify(contents)).toBe(1);
      expect(r.stderr).toContain(INVALID);
      expect(r.exported).toBeUndefined();
      expect(r.stdout + r.stderr).not.toContain(MIXED.slice(0, 20));
    }
    put(`${"a".repeat(16)}\n`);
    expect(shell().exported).toBe("a".repeat(16));
    put(`${"a".repeat(128)}\n`);
    expect(shell().exported).toBe("a".repeat(128));
  });

  it("refuses a symlink or a non-regular file", () => {
    const real = join(tmp, "elsewhere");
    writeFileSync(real, `${MIXED}\n`);
    symlinkSync(real, idFile());
    let r = shell();
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/is a symlink; refusing to use it/);
    expect(r.exported).toBeUndefined();
    rmSync(idFile());
    mkdirSync(idFile());
    r = shell();
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/is not a regular file/);
  });
});

describe("scripts/serve-local.mjs: TRAKT_CLIENT_ID", () => {
  /**
   * Run the real script with synthetic settings. A preloaded module replaces child_process.spawn, so a
   * run that passes every check reports SPAWN_BLOCKED instead of starting Next; the working directory is
   * an empty temporary one as a second guard.
   */
  function serve(trakt: string | undefined) {
    const block = join(tmp, "block-spawn.mjs");
    writeFileSync(
      block,
      `import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
cp.spawn = () => { console.log("SPAWN_BLOCKED"); process.exit(0); };
syncBuiltinESMExports();
`,
    );
    const sock = join(tmp, "Library", "Application Support", "Bookswipe", "run");
    const env = {
      PATH: "/usr/bin:/bin",
      HOME: tmp,
      APP_ORIGIN: "http://localhost:3000",
      DATABASE_URL: `postgresql:///bookswipe?${new URLSearchParams({ host: sock, port: "55432" })}`,
      HARDCOVER_CLIENT_ID: "synthetic-hardcover-id",
      HARDCOVER_CLIENT_SECRET: "synthetic-hardcover-secret",
      BOOKSWIPE_KEY_MATERIAL: "a1".repeat(32),
      ...(trakt === undefined ? {} : { TRAKT_CLIENT_ID: trakt }),
    } as unknown as NodeJS.ProcessEnv;
    const r = spawnSync(process.execPath, ["--import", pathToFileURL(block).href, SERVE], { cwd: tmp, env, encoding: "utf8", timeout: 20_000 });
    return { status: r.status, out: r.stdout + r.stderr, blocked: r.stdout.includes("SPAWN_BLOCKED") };
  }

  it("passes a mixed-case 43-character ID, a legacy hex ID, and no ID", () => {
    for (const id of [MIXED, LEGACY, undefined]) {
      const r = serve(id);
      expect(r.out).not.toContain("Invalid Trakt client ID");
      expect(r.blocked).toBe(true);
      expect(r.status).toBe(0);
    }
  });

  it("stops before starting Next on whitespace, invalid characters or a bad length, without echoing the value", () => {
    for (const id of [" ", `${MIXED} `, `${MIXED.slice(0, 20)} ${MIXED.slice(20)}`, `${MIXED}\r`, `${MIXED}!`, `${MIXED.slice(0, 30)}é${MIXED.slice(31)}`, "a".repeat(15), "a".repeat(129)]) {
      const r = serve(id);
      expect(r.status, JSON.stringify(id)).toBe(1);
      expect(r.out).toContain(`serve-local: ${INVALID}`);
      expect(r.blocked).toBe(false);
      expect(r.out).not.toContain(MIXED.slice(0, 20));
    }
  });
});
