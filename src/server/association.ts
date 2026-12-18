import "server-only";

/** Apple app ids look like `TEAMID.bundle.id`: a 10-character team id, then the bundle id. */
export const APPLE_APP_ID = /^[A-Z0-9]{10}\.[A-Za-z0-9][A-Za-z0-9.-]*$/;

/** The configured Apple app ids, or null when unset or malformed (a bad value serves nothing). */
export function appleAppIds(env: NodeJS.ProcessEnv = process.env): string[] | null {
  const raw = env.APPLE_APP_IDS?.trim();
  if (!raw) return null;
  const ids = raw.split(",").map((s) => s.trim());
  return ids.every((id) => APPLE_APP_ID.test(id)) ? ids : null;
}

/** The configured Digital Asset Links statements, or null when unset or malformed. */
export function androidAssetLinks(env: NodeJS.ProcessEnv = process.env): unknown[] | null {
  const raw = env.ANDROID_ASSET_LINKS?.trim();
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

const HEADERS = { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" };
const missing = () => new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });

/** GET /.well-known/apple-app-site-association: passkeys (webcredentials) and the native sign-in return link. */
export function appleAssociation(env: NodeJS.ProcessEnv = process.env): Response {
  const ids = appleAppIds(env);
  if (!ids) return missing();
  const body = {
    webcredentials: { apps: ids },
    applinks: { details: [{ appIDs: ids, components: [{ "/": "/auth/native/*" }] }] },
  };
  return new Response(JSON.stringify(body), { status: 200, headers: HEADERS });
}

/** GET /.well-known/assetlinks.json: Android's equivalent. */
export function androidAssociation(env: NodeJS.ProcessEnv = process.env): Response {
  const links = androidAssetLinks(env);
  return links ? new Response(JSON.stringify(links), { status: 200, headers: HEADERS }) : missing();
}
