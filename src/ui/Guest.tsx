"use client";
// Someone else's template, ranked without an account: its page, the comparisons, the ranking so far and
// saving it as a pile. `client/guest.ts` holds the ranking; nothing here reports to whoever made it.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ApiError, get } from "@/client/api";
import { artUrl, choicesIn, forgetProgress, GuestStore, keptProgress, markSaving, progressToSave, startProgress, type GuestProgress } from "@/client/guest";
import type { PileTemplate } from "@/domain/pile-template";
import type { Unit } from "@/domain/types";
import { copyForUnit } from "./copy";
import { Help } from "./Help";
import { Play } from "./Play";
import { Dialog, ToastProvider } from "./primitives";
import { Credit, PublicBody } from "./PublicShelf";
import { SignInDialog, type Available } from "./SignIn";
import { TemplateGone } from "./TemplateGone";
import { TemplateIntro } from "./TemplateIntro";
import "./share.css";

const SAVE_PATH = "/t/save";
const none = () => undefined;
const choices = (n: number) => `${n.toLocaleString()} ${n === 1 ? "choice" : "choices"}`;

function Foot({ unit }: { unit: Unit }) {
  return (
    <footer className="pub-foot">
      <p>
        Made with <a href="/">SwipeSort</a> · <a href="/methodology">Methodology</a>
        <Credit unit={unit === "book" ? undefined : unit} />
      </p>
      <p>
        <a href="/copyright">Copyright &amp; takedown</a> · <a href="/privacy">Privacy</a>
      </p>
    </footer>
  );
}

function StartOver({ open, onClose, onConfirm }: { open: boolean; onClose: () => void; onConfirm: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} label="Start over">
      <h2>Start over?</h2>
      <p className="muted">This deletes your ranking from this browser.</p>
      <div className="dialog-actions">
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button className="btn danger" onClick={onConfirm}>
          Start over
        </button>
      </div>
    </Dialog>
  );
}

type Visitor = { signedIn: boolean; available: Available };

/** The page behind a template's link. */
export function TemplatePage(p: Visitor & { token: string; version: number; template: PileTemplate; saved: string | null }) {
  const [store, setStore] = useState<GuestStore | null>(null);
  const [kept, setKept] = useState<GuestProgress | null>(null);
  const [asking, setAsking] = useState(false);
  useEffect(() => setKept(keptProgress(p.token, p.version)), [p.token, p.version]);

  // Read again: another tab may have started since this page opened.
  const resume = () => setStore(new GuestStore(keptProgress(p.token, p.version) ?? startProgress(p.token, p.version, p.template)));
  const startOver = () => {
    setAsking(false);
    forgetProgress(p.token);
    setStore(new GuestStore(startProgress(p.token, p.version, p.template)));
  };
  if (store) return <GuestRanking key={store.current.seed} store={store} signedIn={p.signedIn} available={p.available} onStartOver={startOver} />;

  const older = !!kept && kept.version !== p.version;
  return (
    <div className="public">
      <main className="pub-page">
        <TemplateIntro template={p.template} poster={(id) => artUrl(p.token, id)}>
          <div className="tpl-start">
            {kept ? (
              <p>
                You have {choices(choicesIn(kept))} here{older && ", in an earlier version of this template"}.
              </p>
            ) : (
              p.saved && <p>You already saved a ranking of this as a pile.</p>
            )}
            <div className="tpl-actions">
              {!kept && p.saved ? (
                <a className="btn primary" href={`/s/${p.saved}`}>
                  Open your pile
                </a>
              ) : (
                <button className="btn primary" onClick={resume}>
                  {kept ? "Resume" : "Start ranking"}
                </button>
              )}
              {(kept || p.saved) && (
                <button className="btn" onClick={() => (kept ? setAsking(true) : startOver())}>
                  {older ? "Start over with the new version" : "Start over"}
                </button>
              )}
            </div>
            <p className="muted share-fine">No account needed. Your choices stay in this browser until you save them, and whoever made this never sees them.</p>
          </div>
        </TemplateIntro>
        <Foot unit={p.template.unit} />
      </main>
      <StartOver open={asking} onClose={() => setAsking(false)} onConfirm={startOver} />
    </div>
  );
}

/** Where a service's sign-in comes back to: which ranking it was for is known only here, in the browser. */
export function SaveGuestPage(p: Visitor & { notice: string | null }) {
  const [store, setStore] = useState<GuestStore | null | undefined>(undefined);
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    const kept = progressToSave();
    setStore(kept && new GuestStore(kept));
  }, []);
  if (store)
    return (
      <GuestRanking
        key={store.current.seed}
        store={store}
        signedIn={p.signedIn}
        available={p.available}
        notice={p.notice}
        first={fresh ? "play" : "ranking"}
        saveNow={p.signedIn && !p.notice && !fresh}
        onStartOver={() => {
          const { token, version, template } = store.current;
          forgetProgress(token);
          setFresh(true);
          setStore(new GuestStore(startProgress(token, version, template)));
        }}
      />
    );
  return (
    <div className="public">
      <main className="pub-page nf">
        <h1 className="pub-h1">{store === undefined ? "One moment…" : "Nothing to save here"}</h1>
        {store === null && (
          <>
            <p className="pub-q">This browser has no ranking waiting to be saved. Open the template&apos;s link again to rank it.</p>
            <a className="btn primary" href="/">
              Go to SwipeSort
            </a>
          </>
        )}
      </main>
    </div>
  );
}

function GuestRanking({ store, available, notice, first = "play", saveNow, onStartOver, ...p }: Visitor & { store: GuestStore; notice?: string | null; first?: "play" | "ranking"; saveNow?: boolean; onStartOver: () => void }) {
  const snap = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const { token, template } = store.current;
  const copy = copyForUnit(template.unit);
  const [view, setView] = useState(first);
  const [help, setHelp] = useState(false);
  const [asking, setAsking] = useState(false);
  const [signing, setSigning] = useState(false);
  const [signedIn, setSignedIn] = useState(p.signedIn);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The pile this account already has from this version. */
  const [other, setOther] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const saving = useRef(false);

  useEffect(() => store.open(), [store]);
  // A page can be older than the withdrawal of what it shows. Offline, going on is fine.
  useEffect(() => {
    get(`/api/template/${token}`).catch((e) => e instanceof ApiError && e.code === "template_withdrawn" && setGone(true));
  }, [token]);

  const save = useCallback(
    async (another = false) => {
      if (saving.current) return;
      saving.current = true;
      setBusy(true);
      setError(null);
      try {
        const id = await store.save(another);
        setSaved(id);
        window.location.assign(`/s/${id}`);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) {
          setSignedIn(false);
          setSigning(true);
        } else if (e instanceof ApiError && e.code === "already_saved") setOther(String(e.body.pile));
        else if (e instanceof ApiError && e.code === "template_withdrawn") setGone(true);
        else setError(e instanceof Error ? e.message : "Couldn't save. Try again.");
      } finally {
        saving.current = false;
        setBusy(false);
      }
    },
    [store],
  );
  const autoSaved = useRef(false);
  useEffect(() => {
    if (!saveNow || autoSaved.current) return;
    autoSaved.current = true;
    void save();
  }, [saveNow, save]);

  const order = snap.projection!.order;
  const art = useMemo(() => new Map(template.entries.map((e) => [e.id, e.art])), [template]);
  if (gone) return <TemplateGone />;
  if (saved)
    return (
      <div className="public">
        <main className="pub-page nf">
          <h1 className="pub-h1">Saved</h1>
          <a className="btn primary" href={`/s/${saved}`}>
            Open your pile
          </a>
        </main>
      </div>
    );

  if (view === "play") {
    const prompt = snap.round!.prompt;
    return (
      <div className="tpl-play">
        <ToastProvider>
          <Play
            snap={snap}
            shelfName={template.title}
            question={template.question}
            notice={
              <div className="banner">
                <span>{store.full ? "This is as long as a ranking can get here. Save it to go on." : "Kept only in this browser."}</span>
                <span className="spacer" />
                <button className="btn small" onClick={() => setView("ranking")}>
                  Ranking so far
                </button>
              </div>
            }
            onExit={() => setView("ranking")}
            onChoose={(r) => prompt && store.dispatch({ t: "judge", ...prompt, r })}
            onSkip={() => prompt && store.dispatch({ t: "skip", ...prompt })}
            onSkipSide={(key, against) => store.dispatch({ t: "skipSide", key, other: against })}
            onExclude={(key) => store.dispatch({ t: "exclude", keys: [key] })}
            onTier={(key, tier) => store.dispatch({ t: "tier", keys: [key], tier, before: null })}
            onUndo={() => store.dispatch({ t: "undo" })}
            onRestoreView={() => store.dispatch({ t: "restore", keys: [...snap.state.excluded] })}
            onPalette={none}
            onHelp={() => setHelp(true)}
          />
          <Help open={help} onClose={() => setHelp(false)} copy={copy} playOnly />
        </ToastProvider>
      </div>
    );
  }

  const out = snap.state.excluded.size;
  return (
    <div className="public">
      <main className="pub-page tpl-ranking">
        <PublicBody
          shelf={{
            title: "Your ranking so far",
            question: template.question,
            scope: { kind: "ranking" },
            unit: "item",
            publishedAt: "",
            entries: order.map((k, i) => {
              const e = snap.entities.get(k)!;
              const imageId = art.get(k);
              return { rank: i + 1, tier: null, title: e.name, subtitle: e.authors, poster: imageId ? { imageId } : null };
            }),
          }}
          poster={(id) => artUrl(token, id)}
          empty="Nothing ranked yet."
        >
          <div className="tpl-start">
            {notice && (
              <p className="landing-notice" role="status">
                {notice}
              </p>
            )}
            <p className="num">
              {order.length} of {copy.count(snap.active.length)} ranked, from {choices(snap.state.judgments.length)}.
              {out > 0 && (
                <>
                  {" "}
                  {out} left out.{" "}
                  <button className="btn small" onClick={() => store.dispatch({ t: "restore", keys: [...snap.state.excluded] })}>
                    Put back
                  </button>
                </>
              )}
            </p>
            <div className="tpl-actions">
              <button className="btn primary" disabled={busy} onClick={() => (signedIn ? void save() : setSigning(true))}>
                {busy ? "Saving…" : "Save as my pile"}
              </button>
              <button className="btn" disabled={busy} onClick={() => (store.resume(), setView("play"))}>
                Keep ranking
              </button>
              <button className="btn quiet" disabled={busy} onClick={() => setAsking(true)}>
                Start over
              </button>
            </div>
            {error && (
              <p className="share-error" role="alert">
                {error}
              </p>
            )}
            {snap.status === "error" && <p className="share-error">This browser isn&apos;t keeping your ranking. Save it before you close the page.</p>}
            <p className="muted share-fine">{signedIn ? "It becomes a private pile in your account." : "Saving needs an account, and a passkey is enough for one. It becomes a private pile there."} Whoever made this template isn&apos;t told.</p>
          </div>
        </PublicBody>
        <Foot unit={template.unit} />
      </main>
      {signing && (
        <SignInDialog
          title="Save your ranking"
          open
          onClose={() => setSigning(false)}
          available={available}
          returnTo={SAVE_PATH}
          onLeave={() => markSaving(store.current)}
          onSignedIn={() => {
            setSignedIn(true);
            setSigning(false);
            void save();
          }}
        />
      )}
      <StartOver open={asking} onClose={() => setAsking(false)} onConfirm={onStartOver} />
      <Dialog open={!!other} onClose={() => setOther(null)} label="Already saved">
        <h2>You already saved this one</h2>
        <p className="muted">Your account has a pile with a ranking of this template. This one can be another pile.</p>
        <div className="dialog-actions">
          <button
            className="btn"
            onClick={() => {
              setOther(null);
              void save(true);
            }}
          >
            Save as another pile
          </button>
          <a className="btn primary" href={`/s/${other}`}>
            Open that pile
          </a>
        </div>
      </Dialog>
    </div>
  );
}
