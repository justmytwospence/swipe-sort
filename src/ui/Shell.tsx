"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { BookOpen, Library, LibraryBig, CircleUser, RefreshCw } from "lucide-react";
import { reloadLibrary, useAutoSync, useMe, useSync } from "@/client/library";
import { reloadShelves, useShelves } from "@/client/shelves";
import { useTraktAutoSync, useTraktSync } from "@/client/trakt";
import { Wordmark } from "./Brand";
import { ToastProvider } from "./primitives";

export function Shell({ children, immersive = false }: { children: ReactNode; immersive?: boolean }) {
  const path = usePathname();
  const me = useMe();
  const { shelves } = useShelves();
  useAutoSync(me);
  useTraktAutoSync(me);
  const sync = useSync();
  useEffect(() => {
    if (sync.status?.run?.phase === "done" && !sync.running) {
      void reloadShelves();
      void reloadLibrary();
    }
  }, [sync.status?.run?.phase, sync.running]);
  const current = (href: string) => (path.startsWith(href) ? "page" : undefined);
  const onShelves = path === "/" || path.startsWith("/new") || path.startsWith("/s/");
  return (
    <div className={`shell ${immersive ? "immersive" : ""}`}>
      {!immersive && (
        <nav className="rail" aria-label="Main">
          <Wordmark />
          <div className="rail-nav">
            <Link href="/" className="rail-link" aria-current={path === "/" ? "page" : undefined}>
              <LibraryBig size={18} aria-hidden /> <span>Piles</span>
            </Link>
            <Link href="/library" className="rail-link" aria-current={current("/library")}>
              <Library size={18} aria-hidden /> <span>Library</span>
            </Link>
            <Link href="/methodology" className="rail-link" aria-current={current("/methodology")}>
              <BookOpen size={18} aria-hidden /> <span>Methodology</span>
            </Link>
          </div>
          {(shelves?.length ?? 0) > 0 && (
            <>
              <div className="rail-section" id="rail-recent">
                Recent
              </div>
              <div className="rail-recent">
                {(shelves ?? []).slice(0, 12).map((s) => (
                  <Link key={s.id} href={`/s/${s.id}`} aria-current={path.startsWith(`/s/${s.id}`) ? "page" : undefined}>
                    {s.name}
                  </Link>
                ))}
              </div>
            </>
          )}
          <div className="rail-foot">
            {(me?.connections?.hardcover?.state === "connected" || me?.connections?.trakt?.state === "connected") && <SyncLine />}
            <Link href="/account" className="rail-link" aria-current={current("/account")}>
              <CircleUser size={18} aria-hidden /> <span>{me?.account.username ?? "Account"}</span>
            </Link>
          </div>
        </nav>
      )}
      <main className="main">
        <ToastProvider>
          {!immersive && <SyncBanner />}
          {children}
        </ToastProvider>
      </main>
      {!immersive && (
        <nav className="tabbar" aria-label="Main">
          <Link href="/" aria-current={onShelves ? "page" : undefined}>
            <LibraryBig size={20} aria-hidden />
            Piles
          </Link>
          <Link href="/library" aria-current={current("/library")}>
            <Library size={20} aria-hidden />
            Library
          </Link>
          <Link href="/methodology" aria-current={current("/methodology")}>
            <BookOpen size={20} aria-hidden />
            Methodology
          </Link>
          <Link href="/account" aria-current={current("/account")}>
            <CircleUser size={20} aria-hidden />
            Account
          </Link>
        </nav>
      )}
    </div>
  );
}

/**
 * The rail's one Sync action: syncs every connected, healthy source (Hardcover and/or Trakt) at once.
 * Each source keeps its own progress and error, so one failing never stops the other.
 */
function SyncLine() {
  const me = useMe();
  const hardcover = useSync();
  const trakt = useTraktSync();
  const sources = [
    me?.connections.hardcover.state === "connected" ? { label: "Hardcover", sync: hardcover, last: me.connections.hardcover.lastSyncedAt } : null,
    me?.connections.trakt?.state === "connected" ? { label: "Trakt", sync: trakt, last: me.connections.trakt.lastSyncedAt } : null,
  ].filter((x): x is NonNullable<typeof x> => x != null);
  const running = sources.some((s) => s.sync.running);
  const fetched = sources.reduce((n, s) => n + (s.sync.running ? (s.sync.status?.run?.fetched ?? 0) : 0), 0);
  const onlyBooks = sources.length === 1 && sources[0].label === "Hardcover";
  // The stalest source decides the label: "Synced 2h ago" only when every source has synced.
  const lasts = sources.map((s) => s.last);
  const last = lasts.every(Boolean) ? (lasts as string[]).reduce((a, b) => (a < b ? a : b), lasts[0] ?? "") : null;
  const label = running ? `Syncing · ${fetched} ${onlyBooks ? "books" : "items"}` : last ? `Synced ${ago(last)}` : "Sync library";
  const start = () => {
    for (const s of sources) if (!s.sync.running) void s.sync.start();
  };
  return (
    <button className="rail-link rail-sync" onClick={start} disabled={running || !sources.length} title={`Sync with ${sources.map((s) => s.label).join(" and ")}`} aria-label={label}>
      <RefreshCw size={16} className={running ? "spin" : ""} aria-hidden />
      <span>{label}</span>
    </button>
  );
}

export function ago(iso: string): string {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function SyncBanner() {
  return (
    <>
      <HardcoverBanner />
      <TraktBanner />
    </>
  );
}

function TraktBanner() {
  const me = useMe();
  const sync = useTraktSync();
  const trakt = me?.connections?.trakt;
  if (trakt?.connected && (trakt.state === "reconnect" || sync.error === "reconnect"))
    return (
      <div className="banner" role="status">
        <span>SwipeSort lost access to your Trakt history. Your piles are safe.</span>
        <span className="spacer" />
        <Link className="btn small brass" href="/account#connection-trakt">
          Reconnect Trakt
        </Link>
      </div>
    );
  if (sync.error && trakt?.connected)
    return (
      <div className="banner" role="status">
        <span>Trakt sync stopped: {sync.error}</span>
        <span className="spacer" />
        <button className="btn small" onClick={() => void sync.resume()}>
          Resume sync
        </button>
        <button className="btn small" onClick={() => void sync.start()}>
          Retry
        </button>
      </div>
    );
  return null;
}

function HardcoverBanner() {
  const me = useMe();
  const sync = useSync();
  const hardcover = me?.connections?.hardcover;
  if (hardcover?.connected && (hardcover.state === "reconnect" || sync.error === "reconnect"))
    return (
      <div className="banner" role="status">
        <span>SwipeSort lost access to your Hardcover library. Your piles are safe.</span>
        <span className="spacer" />
        <a className="btn small brass" href="/api/auth/start">
          Reconnect Hardcover
        </a>
      </div>
    );
  if (sync.error && hardcover?.connected)
    return (
      <div className="banner" role="status">
        <span>Hardcover sync stopped: {sync.error}</span>
        <span className="spacer" />
        <button className="btn small" onClick={() => void sync.resume()}>
          Resume sync
        </button>
        <button className="btn small" onClick={() => void sync.start()}>
          Retry
        </button>
      </div>
    );
  return null;
}
