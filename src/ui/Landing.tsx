"use client";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Undo2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { runPasskey, PasskeyError, type PasskeyPurpose } from "@/client/passkeys";
import { onSignInClick, signInPath } from "@/client/signin";
import { attachSwipe } from "./controls";
import { Dialog, shortcutAllowed } from "./primitives";
import { SampleArt, type SampleId } from "./SampleArt";
import { ThemePicker } from "./Theme";
import { Wordmark } from "./Brand";
import "./play.css";
import "./landing.css";

const PROVIDER_LABEL: Record<string, string> = { hardcover: "Hardcover", trakt: "Trakt" };

/** Sign-in outcomes reported back by the OAuth callbacks, worded for the provider that was used. */
export function signinMessage(signin: string | undefined, provider: string | undefined): string | null {
  const label = PROVIDER_LABEL[provider ?? "hardcover"] ?? "Hardcover";
  const messages: Record<string, string> = {
    denied: `Sign-in was cancelled on ${label}. Nothing was shared.`,
    expired: "That sign-in link expired. Try again.",
    failed: `${label} sign-in didn't complete. Try again.`,
    disconnected: `That ${label} account was disconnected from SwipeSort. Sign in another way, then reconnect it from Account.`,
    unavailable: `${label} sign-in isn't available right now.`,
  };
  return signin && Object.hasOwn(messages, signin) ? messages[signin] : null;
}

export type Available = { hardcover: boolean; trakt: boolean };

const BOOKS: Record<SampleId, { title: string; author: string }> = {
  frankenstein: { title: "Frankenstein", author: "Mary Shelley" },
  dracula: { title: "Dracula", author: "Bram Stoker" },
  invisible: { title: "The Invisible Man", author: "H. G. Wells" },
};

/** Every pair once: a three-book round robin. */
export const SAMPLE_PAIRS: [SampleId, SampleId][] = [
  ["frankenstein", "dracula"],
  ["invisible", "frankenstein"],
  ["dracula", "invisible"],
];

const QUESTION = "Which book did you like more?";

export function sampleResult(winners: SampleId[]): { tie: boolean; rows: { id: SampleId; wins: number }[] } {
  const ids = Object.keys(BOOKS) as SampleId[];
  const wins = (id: SampleId) => winners.filter((w) => w === id).length;
  const rows = ids.map((id) => ({ id, wins: wins(id) })).sort((a, b) => b.wins - a.wins || ids.indexOf(a.id) - ids.indexOf(b.id));
  return { tie: rows.every((r) => r.wins === rows[0].wins), rows };
}

export function Landing({ signin, provider, available = { hardcover: true, trakt: false } }: { signin?: string; provider?: string; available?: Available }) {
  const [start, setStart] = useState(false);
  const notice = signinMessage(signin, provider);
  const [winners, setWinners] = useState<SampleId[]>([]);
  const [lean, setLean] = useState<{ dx: number; progress: number } | null>(null);
  const surface = useRef<HTMLDivElement>(null);
  const swipe = useRef<ReturnType<typeof attachSwipe> | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const index = winners.length;
  const done = index >= SAMPLE_PAIRS.length;
  const pair = done ? null : SAMPLE_PAIRS[index];

  // One winner per pair. A callback rendered for an earlier pair is stale and ignored.
  const pick = useCallback((side: "a" | "b", at: number) => {
    setWinners((w) => (w.length !== at || at >= SAMPLE_PAIRS.length ? w : [...w, SAMPLE_PAIRS[at][side === "a" ? 0 : 1]]));
  }, []);
  const undo = useCallback(() => setWinners((w) => w.slice(0, -1)), []);

  const pickRef = useRef(pick);
  const indexRef = useRef(index);
  useEffect(() => {
    pickRef.current = pick;
    indexRef.current = index;
  });

  useEffect(() => {
    const el = surface.current;
    if (!el) return;
    swipe.current = attachSwipe(el, {
      onMove: (dx, progress) => setLean({ dx, progress }),
      onCommit: (side) => {
        setLean(null);
        pickRef.current(side === "left" ? "a" : "b", indexRef.current);
      },
      onCancel: () => setLean(null),
    });
    return () => {
      swipe.current?.cancel();
      swipe.current?.dispose();
      swipe.current = null;
    };
  }, [done]);

  useEffect(() => {
    if (done) heading.current?.focus();
  }, [done]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && swipe.current?.cancel()) return e.preventDefault();
      if (!shortcutAllowed(e)) return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        if (done) return;
        e.preventDefault();
        pick(e.key === "ArrowLeft" ? "a" : "b", index);
      } else if (e.key === "z" || e.key === "Z") {
        if (index > 0) (e.preventDefault(), undo());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [done, index, pick, undo]);

  const onClick = (side: "a" | "b") => (e: MouseEvent) => {
    if (e.detail > 1 || swipe.current?.consumedClick()) return; // second click of a double click, or the click after a swipe
    pick(side, index);
  };
  const leanSide = lean ? (lean.dx < 0 ? "a" : "b") : null;
  const result = done ? sampleResult(winners) : null;

  return (
    <main className="play landing">
      <header className="play-top">
        <Wordmark />
        <div className="play-where">
          <span className="play-progress num">{done ? "Sample complete" : `Sample · ${index + 1} of ${SAMPLE_PAIRS.length}`}</span>
        </div>
        <div className="play-top-r">
          <button className="btn quiet icon" onClick={undo} disabled={index === 0} aria-label="Undo (Z)" title="Undo (Z)">
            <Undo2 size={18} />
          </button>
        </div>
      </header>

      <p className="sr-only" aria-live="polite">
        {pair ? `Pair ${index + 1} of ${SAMPLE_PAIRS.length}: ${BOOKS[pair[0]].title} or ${BOOKS[pair[1]].title}` : ""}
      </p>

      {pair ? (
        <>
          <h1 className="play-q">{QUESTION}</h1>
          <div className={`play-surface ${lean ? "leaning" : ""}`} ref={surface}>
            {(["a", "b"] as const).map((side, i) => {
              const id = pair[i];
              const b = BOOKS[id];
              const other = leanSide && leanSide !== side ? lean!.progress : 0;
              return (
                <div key={`${index}-${id}`} className={`cand ${side} ${leanSide === side ? "lean" : ""}`} style={other ? { opacity: 1 - other * 0.5 } : undefined}>
                  <button className="cand-pick" onClick={onClick(side)} aria-label={`${b.title} by ${b.author}`} aria-keyshortcuts={side === "a" ? "ArrowLeft" : "ArrowRight"}>
                    <span className="cand-art">
                      <span className="cand-cover">
                        <span className="cover sample">
                          <SampleArt id={id} />
                        </span>
                      </span>
                    </span>
                    <span className="cand-cap">
                      <span className="cand-title serif">{b.title}</span>
                      <span className="cand-by">{b.author}</span>
                      <span className="cand-hint" aria-hidden>
                        {side === "a" ? <ArrowLeft size={14} /> : <ArrowRight size={14} />}
                      </span>
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <section className="sample-result" aria-labelledby="sample-result-h">
          <h1 id="sample-result-h" ref={heading} tabIndex={-1}>
            {result!.tie ? "Three-way tie" : "Your sample ranking"}
          </h1>
          <p className="muted">{result!.tie ? "Each book won once, so none ranks above the others." : "From three choices, one per pair."}</p>
          {result!.tie ? (
            <ul className="sample-list">
              {result!.rows.map((r) => (
                <SampleRow key={r.id} id={r.id} wins={r.wins} />
              ))}
            </ul>
          ) : (
            <ol className="sample-list">
              {result!.rows.map((r, i) => (
                <SampleRow key={r.id} id={r.id} wins={r.wins} n={i + 1} />
              ))}
            </ol>
          )}
          <button className="btn" onClick={() => setWinners([])}>
            Try again
          </button>
        </section>
      )}

      <footer className="landing-foot">
        <p className="landing-pitch">Rank books, movies, TV and your own lists, two at a time.</p>
        {notice ? (
          <p className="landing-notice" role="status">
            {notice}
          </p>
        ) : null}
        <button className="btn primary landing-cta" onClick={() => setStart(true)}>
          Start ranking
        </button>
        <p className="landing-fine">Read-only access to the services you connect. Piles are private until you share them.</p>
        <div className="landing-meta">
          <p className="landing-links">
            <Link href="/methodology">Methodology</Link> · <Link href="/privacy">Privacy</Link> · <Link href="/copyright">Copyright</Link>
          </p>
          <ThemePicker compact />
        </div>
      </footer>
      <StartDialog open={start} onClose={() => setStart(false)} available={available} />
    </main>
  );
}

function SampleRow({ id, wins, n }: { id: SampleId; wins: number; n?: number }) {
  const b = BOOKS[id];
  return (
    <li>
      {n != null && <span className="sample-n num" aria-hidden>{n}</span>}
      <span className="cover sample sample-thumb">
        <SampleArt id={id} />
      </span>
      <span className="sample-text">
        <span className="serif">{b.title}</span>
        <span className="faint">{b.author}</span>
      </span>
      <span className="sample-wins num">
        {wins} {wins === 1 ? "win" : "wins"}
      </span>
    </li>
  );
}

/** One compact sign-in dialog: passkeys first, then each configured service. */
function StartDialog({ open, onClose, available }: { open: boolean; onClose: () => void; available: Available }) {
  const [busy, setBusy] = useState<PasskeyPurpose | null>(null);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    if (busy) return;
    setError(null);
    onClose();
  };
  const passkey = async (purpose: PasskeyPurpose) => {
    setBusy(purpose);
    setError(null);
    try {
      await runPasskey(purpose);
      window.location.assign("/");
    } catch (e) {
      setError(e instanceof PasskeyError ? e.message : "The passkey didn't work. Try again.");
      setBusy(null);
    }
  };
  return (
    <Dialog open={open} onClose={close} label="Start ranking">
      <div className="signin">
        <h2>Start ranking</h2>
        <p className="muted">New here? Create a passkey or continue with a service, and your account is made the first time. Coming back? Use the same method again.</p>
        <div className="signin-options">
          <button className="btn primary" onClick={() => void passkey("login")} disabled={!!busy}>
            {busy === "login" ? "Waiting for passkey…" : "Sign in with a passkey"}
          </button>
          <button className="btn" onClick={() => void passkey("create")} disabled={!!busy}>
            {busy === "create" ? "Waiting for passkey…" : "Create a passkey"}
          </button>
          {available.hardcover && (
            <a className="btn" href={signInPath("hardcover")} onClick={onSignInClick("hardcover")} aria-disabled={!!busy || undefined}>
              Continue with Hardcover
            </a>
          )}
          {available.trakt && (
            <a className="btn" href={signInPath("trakt")} onClick={onSignInClick("trakt")} aria-disabled={!!busy || undefined}>
              Continue with Trakt
            </a>
          )}
        </div>
        {error && (
          <p className="signin-error" role="alert">
            {error}
          </p>
        )}
        <p className="faint signin-fine">
          Link more services and sign-in methods later from Account; they all open the same piles. A passkey that is your only way in can&apos;t be recovered if you lose it, so add a second passkey or link a service.
        </p>
        {available.trakt && <p className="faint signin-fine">SwipeSort uses Trakt but is not endorsed or certified by Trakt.</p>}
      </div>
    </Dialog>
  );
}
