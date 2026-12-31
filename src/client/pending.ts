"use client";
// Unacknowledged actions survive reloads in IndexedDB, scoped by account and shelf.

import type { Action, Prompt, Tier } from "@/domain/types";
import { forgetFeeds } from "./feedCache";
import { forgetImports } from "./importIdentity";

export type Pending = {
  actionId: string;
  action: Action;
  nextPrompt: Prompt | null;
  at: number;
  /** The tier session it was done in. */
  within?: Tier;
  /** A comparison the server refused because the pile changed: kept until you save or discard it. */
  aside?: true;
  /** Set aside, then kept: sent as evidence, not as the answer to the current pair. */
  reviewed?: true;
};

const DB = "bookswipe";
const STORE = "pending";

function open(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<any> | void): Promise<T | undefined> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const db = await open();
  if (!db) return undefined;
  return new Promise((resolve) => {
    const t = db.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(r ? (r.result as T) : undefined);
    t.onerror = () => resolve(undefined);
  });
}

const key = (account: string, shelf: string) => `${account}:${shelf}`;

export async function loadPending(account: string, shelf: string): Promise<Pending[]> {
  return ((await tx<Pending[]>("readonly", (s) => s.get(key(account, shelf)))) ?? []).filter((p) => p && p.actionId);
}

export async function savePending(account: string, shelf: string, items: Pending[]): Promise<void> {
  await tx("readwrite", (s) => (items.length ? s.put(items, key(account, shelf)) : s.delete(key(account, shelf))));
}

export async function clearAllPending(): Promise<void> {
  await tx("readwrite", (s) => s.clear());
}

/** Delete every queued item not owned by `account`. */
async function clearOthers(account: string): Promise<void> {
  const keys = ((await tx<IDBValidKey[]>("readonly", (s) => s.getAllKeys())) ?? []).map(String);
  const stale = keys.filter((k) => !k.startsWith(`${account}:`));
  if (stale.length) await tx("readwrite", (s) => void stale.forEach((k) => s.delete(k)));
}

/**
 * Legacy queues were keyed by the Hardcover username. Move only the named piles (the signed-in owner's
 * verified pile ids) from `from` to the stable account id; anything else is dropped by `bindAccount`.
 */
export async function migrateLegacyPending(from: string, to: string, shelfIds: string[]): Promise<number> {
  let moved = 0;
  for (const shelf of shelfIds) {
    const items = await loadPending(from, shelf);
    if (!items.length) continue;
    const existing = await loadPending(to, shelf);
    const seen = new Set(existing.map((p) => p.actionId));
    await savePending(to, shelf, [...existing, ...items.filter((p) => !seen.has(p.actionId))]);
    await savePending(from, shelf, []);
    moved++;
  }
  return moved;
}

/** The account this browser's queued work belongs to (a stable account id; legacy: a username). */
export function boundAccount(): string | null {
  return typeof localStorage === "undefined" ? null : localStorage.getItem("bs_account");
}

/**
 * Bind queued work to the signed-in account (its stable id). When a different account signs in on this
 * browser, everything queued for anyone else is dropped: work is never replayed across accounts.
 */
export async function bindAccount(account: string): Promise<void> {
  if (typeof localStorage === "undefined") return;
  const prev = localStorage.getItem("bs_account");
  if (prev && prev !== account) await clearOthers(account);
  localStorage.setItem("bs_account", account);
}

export async function forgetAccount(): Promise<void> {
  await clearAllPending();
  await forgetImports();
  await forgetFeeds();
  if (typeof localStorage !== "undefined") localStorage.removeItem("bs_account");
}
