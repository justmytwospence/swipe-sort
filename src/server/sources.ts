import "server-only";
// What the server does for each source in the registry: report its connection, sync it a page at a time,
// find its artwork.
// Everything is called through the module, never captured, because `auth.ts` and the sync drivers import
// each other.

import type { Account } from "./auth";
import { availability, getConfig } from "./config";
import { db } from "./db";
import { rateLimit } from "./http";
import { connectLastfm, disconnectLastfm, httpTransport, lastfmConnection, lastfmSyncStatus, startLastfmSync, syncStep } from "./lastfm";
import { startSync, syncPage, syncStatus } from "./sync";
import { TraktReconnectError } from "./trakt-auth";
import { artworkAllowed, traktArtwork } from "./trakt-images";
import { startTraktSync, traktConnection, traktSyncPage, traktSyncStatus, type TraktSyncStatus } from "./trakt-sync";
import { SOURCE_IDS, type SourceId } from "@/domain/registry";

export type ConnectionState = "connected" | "reconnect" | "disconnected" | "none";
export type ConnectionSummary = { available: boolean; state: ConnectionState; connected: boolean; username: string | null; lastSyncedAt: string | null };

/** `connected: false` answers for an account that isn't linked: a clean, empty status. */
export type SourceSyncStatus = TraktSyncStatus & { connected?: false };

export type ServerSource = {
  /** What /api/me reports. A source without one is left out of it. */
  connection?: (accountId: string) => Promise<ConnectionSummary>;
  sync?: {
    status: (account: Account) => Promise<SourceSyncStatus>;
    /** Start a run if asked, then process one page of it. Rate limited per account and source. */
    step: (account: Account, action: "start" | "continue") => Promise<SourceSyncStatus>;
  };
  /** Sources that connect by username (never a way to sign in). */
  username?: {
    connect: (accountId: string, username: string) => Promise<void>;
    disconnect: (accountId: string) => Promise<void>;
  };
  artwork?: {
    /** The rows' own artwork URLs, server-side only. `artwork.ts` asks the parent for the ones left out. */
    urls: (owner: string, ids: number[]) => Promise<Map<number, string>>;
    /** The image allowlist, checked again before any fetch. */
    allowed: (url: string) => boolean;
  };
};

type Link = { username: string | null; disconnected: boolean; grant_lost: boolean; last_synced_at: string | null };

/** `link` is undefined for an account that never linked the source. */
function summary(available: boolean, link: Link | undefined): ConnectionSummary {
  const state: ConnectionState = !link ? "none" : link.disconnected ? "disconnected" : link.grant_lost ? "reconnect" : "connected";
  return { available, state, connected: state === "connected" || state === "reconnect", username: link?.username ?? null, lastSyncedAt: link?.last_synced_at ?? null };
}

const notConnected = (lastSyncedAt: string | null): SourceSyncStatus => ({ run: null, done: true, lastSyncedAt, connected: false });

export const serverSources: Partial<Record<SourceId, ServerSource>> = {
  hardcover: {
    async connection(accountId) {
      const { rows } = await db().query<Link>(
        `SELECT hardcover_username AS username, hardcover_disconnected_at IS NOT NULL AS disconnected, grant_lost, last_synced_at
           FROM accounts WHERE id = $1 AND hardcover_user_id IS NOT NULL`,
        [accountId],
      );
      return summary(availability().hardcover, rows[0]);
    },
    sync: {
      status: async (account) => (account.hardcover_connected ? syncStatus(account.id) : notConnected(account.last_synced_at)),
      async step(account, action) {
        if (!account.hardcover_connected || account.hardcover_user_id == null) return notConnected(account.last_synced_at);
        await rateLimit("sync", account.id);
        if (action === "start") await startSync(account.id);
        return syncPage(account.id, account.hardcover_user_id);
      },
    },
  },
  trakt: {
    async connection(accountId) {
      const { rows } = await db().query<Link>(
        "SELECT username, disconnected_at IS NOT NULL AS disconnected, grant_lost, last_synced_at FROM trakt_connections WHERE account_id = $1",
        [accountId],
      );
      return summary(availability().trakt, rows[0]);
    },
    sync: {
      async status(account) {
        const c = await traktConnection(account.id);
        return c?.connected ? traktSyncStatus(account.id) : notConnected(c?.lastSyncedAt ?? null);
      },
      async step(account, action) {
        const c = await traktConnection(account.id);
        if (!c?.connected) return notConnected(c?.lastSyncedAt ?? null);
        if (c.lost) throw new TraktReconnectError();
        await rateLimit("sync", `trakt:${account.id}`);
        if (action === "start") await startTraktSync(account.id);
        return traktSyncPage(account.id);
      },
    },
    artwork: { urls: (owner, ids) => traktArtwork(owner, ids), allowed: (url) => artworkAllowed(url) },
  },
  // Gated: nothing reaches it unless SOURCE_IDS has it (`sourceFor`).
  lastfm: {
    async connection(accountId) {
      const c = await lastfmConnection(accountId);
      return summary(!!getConfig().lastfm, c ? { username: c.username, disconnected: !c.connected, grant_lost: false, last_synced_at: c.lastSyncedAt } : undefined);
    },
    username: { connect: (accountId, username) => connectLastfm(accountId, username), disconnect: (accountId) => disconnectLastfm(accountId) },
    sync: {
      async status(account) {
        const c = await lastfmConnection(account.id);
        return c?.connected ? lastfmSyncStatus(account.id) : notConnected(c?.lastSyncedAt ?? null);
      },
      async step(account, action) {
        const c = await lastfmConnection(account.id);
        if (!c?.connected) return notConnected(c?.lastSyncedAt ?? null);
        const transport = httpTransport();
        await rateLimit("sync", `lastfm:${account.id}`);
        if (action === "start") await startLastfmSync(account.id);
        return syncStep(account.id, transport);
      },
    },
  },
};

/** What the server does for a source named in a request; undefined for one there isn't (or that is gated). */
export const sourceFor = (id: string): ServerSource | undefined => ((SOURCE_IDS as string[]).includes(id) ? serverSources[id as SourceId] : undefined);
