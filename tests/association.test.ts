// App association files: set from the environment, 404 when unset or malformed.
import { afterEach, describe, expect, it } from "vitest";
import { GET as apple } from "@/app/.well-known/apple-app-site-association/route";
import { GET as android } from "@/app/.well-known/assetlinks.json/route";

const KEYS = ["APPLE_APP_IDS", "ANDROID_ASSET_LINKS"] as const;
afterEach(() => {
  for (const k of KEYS) delete process.env[k];
});

describe("apple-app-site-association", () => {
  it("serves webcredentials and the native return link as JSON, without a redirect", async () => {
    process.env.APPLE_APP_IDS = "ABCDE12345.net.swipesort.app, ABCDE12345.net.swipesort.app.staging";
    const ids = ["ABCDE12345.net.swipesort.app", "ABCDE12345.net.swipesort.app.staging"];
    const res = apple();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(res.headers.get("location")).toBeNull();
    expect(await res.json()).toEqual({
      webcredentials: { apps: ids },
      applinks: { details: [{ appIDs: ids, components: [{ "/": "/auth/native/*" }] }] },
    });
  });

  it("is 404 when unset or malformed", () => {
    expect(apple().status).toBe(404);
    process.env.APPLE_APP_IDS = "   ";
    expect(apple().status).toBe(404);
    process.env.APPLE_APP_IDS = "ABCDE12345.net.swipesort.app,not-an-app-id";
    expect(apple().status).toBe(404);
  });
});

describe("assetlinks.json", () => {
  const statements = [{ relation: ["delegate_permission/common.get_login_creds"], target: { namespace: "android_app", package_name: "net.swipesort.app", sha256_cert_fingerprints: ["AA:BB"] } }];

  it("serves the configured statements as JSON", async () => {
    process.env.ANDROID_ASSET_LINKS = JSON.stringify(statements);
    const res = android();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.json()).toEqual(statements);
  });

  it("is 404 when unset, not JSON, or not an array", () => {
    expect(android().status).toBe(404);
    process.env.ANDROID_ASSET_LINKS = "{nope";
    expect(android().status).toBe(404);
    process.env.ANDROID_ASSET_LINKS = '{"a":1}';
    expect(android().status).toBe(404);
  });
});
