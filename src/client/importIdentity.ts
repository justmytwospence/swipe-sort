"use client";
// Stable row keys for imported files. What identifies a row (an address, a feed URL, a route) never
// leaves the browser: the server gets an HMAC of it under a random secret kept here, per import. The
// choices made while importing (filters, merges, names) are kept beside it, for the next version of
// the file. Signing out forgets both; the next update then asks you to match the items once.

import { localStore } from "./idb";
import type { Selection } from "./importAdapters";

type Kept = { secret: CryptoKey; selection: Selection };

const tx = localStore("swipesort-imports", "imports");
const at = (account: string, importId: string) => `${account}:${importId}`;

/** A new secret, or null where the browser has no Web Crypto (then rows go without keys). */
export async function newSecret(): Promise<CryptoKey | null> {
  if (typeof crypto === "undefined" || !crypto.subtle) return null;
  return crypto.subtle.importKey("raw", crypto.getRandomValues(new Uint8Array(32)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

export const keepImport = (account: string, importId: string, kept: Kept) => tx("readwrite", (s) => s.put(kept, at(account, importId)));
export const keptImport = async (account: string, importId: string) => (await tx<Kept>("readonly", (s) => s.get(at(account, importId)))) ?? null;
export const forgetImports = () => tx("readwrite", (s) => s.clear());

/** An update gave other piles their own copy of the import: the same secret opens them. */
export async function copyKept(account: string, from: string, to: string[]): Promise<void> {
  const kept = to.length ? await keptImport(account, from) : null;
  if (kept) for (const id of to) await keepImport(account, id, kept);
}

export async function rowKeys(secret: CryptoKey, identities: string[]): Promise<string[]> {
  const enc = new TextEncoder();
  return Promise.all(
    identities.map(async (identity) => {
      const mac = new Uint8Array(await crypto.subtle.sign("HMAC", secret, enc.encode(identity)));
      return btoa(String.fromCharCode(...mac)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    }),
  );
}
