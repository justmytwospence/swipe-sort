"use client";
// The feeds you looked up, as they were read, so asking again can be answered with "nothing changed".
// Only titles, authors, dates, lengths and links are kept, never the feed's text, and only in this browser.

import type { FeedValidators } from "@/server/feed-fetch";
import type { ParsedFeed } from "./feed-xml";
import { localStore } from "./idb";

export type KeptFeed = { feed: ParsedFeed; since: FeedValidators };

export const MAX_KEPT_FEEDS = 100;
export const MAX_KEPT_AGE = 30 * 24 * 60 * 60 * 1000;
/** Raise it when `ParsedFeed` changes: an older copy would lack what is new until its feed changes. */
const VERSION = 1;

const tx = localStore("swipesort-feeds", "feeds", "at");
const key = (account: string, address: string) => `${account}:${address}`;

export async function keptFeed(account: string, address: string, now = Date.now()): Promise<KeptFeed | null> {
  const kept = await tx<KeptFeed & { at: number; v: number }>("readonly", (s) => s.get(key(account, address)));
  return kept?.v === VERSION && kept.at > now - MAX_KEPT_AGE ? { feed: kept.feed, since: kept.since } : null;
}

export const keepFeed = (account: string, address: string, { feed, since }: KeptFeed, now = Date.now()) =>
  tx("readwrite", (s) => {
    const put = s.put({ feed, since, at: now, v: VERSION }, key(account, address));
    const drop = (keys: IDBValidKey[]) => keys.forEach((k) => s.delete(k));
    const old = s.index("at").getAllKeys(IDBKeyRange.upperBound(now - MAX_KEPT_AGE));
    old.onsuccess = () => {
      drop(old.result);
      const all = s.index("at").getAllKeys();
      all.onsuccess = () => drop(all.result.slice(0, -MAX_KEPT_FEEDS));
    };
    return put;
  });

export const forgetFeeds = () => tx("readwrite", (s) => s.clear());
