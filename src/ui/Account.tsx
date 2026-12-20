"use client";
import { useEffect, useRef, useState } from "react";
import { BookOpen, KeyRound, RefreshCw } from "lucide-react";
import { api, ApiError, del, patch, post } from "@/client/api";
import { handednessOf, loadMe, useMe, useSync, type Connection, type Handedness, type Me, type ProviderId } from "@/client/library";
import { removePasskey, runPasskey, PasskeyError } from "@/client/passkeys";
import { linkProvider, onSignInClick, signInPath } from "@/client/signin";
import { forgetAccount } from "@/client/pending";
import { resetStoreAccount } from "@/client/store";
import { useTraktSync } from "@/client/trakt";
import { accountName, automaticName } from "./accountName";
import { Dialog } from "./primitives";
import { ago } from "./Shell";
import { InstallApp } from "./InstallApp";
import { ThemePicker } from "./Theme";
import "./account.css";

const KEYS: { title: string; rows: [string[], string][] }[] = [
  {
    title: "Play",
    rows: [
      [["←", "→"], "Choose a side"],
      [["⇧←", "⇧→"], "Skip a side"],
      [["Space"], "Skip the pair"],
      [["="], "Tie"],
      [["Z"], "Undo"],
      [["I"], "Details"],
      [["E", "← / →"], "Exclude a side"],
      [["?"], "Help"],
      [["Esc"], "Back"],
      [["⌘/Ctrl", "K"], "Command palette"],
    ],
  },
  {
    title: "Quick tier",
    rows: [
      [["S", "A", "B", "C", "D", "F"], "Place in that tier"],
      [["Space"], "Skip"],
    ],
  },
  {
    title: "Suggested tiers",
    rows: [
      [["←", "→"], "Previous / next"],
      [["Enter"], "Use suggestion"],
      [["S", "A", "B", "C", "D", "F"], "Assign and advance"],
    ],
  },
  {
    title: "Pile",
    rows: [
      [["C"], "Continue outside Suggested tiers"],
      [["1", "2", "3", "4"], "Switch views"],
      [["/"], "Search"],
    ],
  },
];

const LABEL: Record<ProviderId, string> = { hardcover: "Hardcover", trakt: "Trakt" };
/** What each service brings, shown as the connection row's heading. */
const DESCRIBE: Record<ProviderId, string> = { hardcover: "Hardcover · Books", trakt: "Trakt · Movies and TV" };
/** For whoever runs the server: what to set when a service isn't configured. */
const SETUP: Record<ProviderId, string> = {
  hardcover: "set HARDCOVER_CLIENT_ID and HARDCOVER_CLIENT_SECRET from your Hardcover developer app",
  trakt: "set TRAKT_CLIENT_ID to the Client ID of your Trakt app",
};
/** Deep-link targets on this page: the Connections section and one row per service. */
const ANCHORS = new Set(["connections", "connection-hardcover", "connection-trakt"]);
/** The service a fresh sign-in was for, so the page comes back to its Connect action. */
const NEXT_LINK = "bs_link_next";

type SyncDriver = ReturnType<typeof useSync>;

function rememberNextLink(provider: ProviderId | undefined) {
  if (!provider) return;
  try {
    sessionStorage.setItem(NEXT_LINK, provider);
  } catch {
    /* storage off: the page still opens on Account */
  }
}

/** The service whose Connect action a just-finished fresh sign-in was for, consumed once. */
function takeNextLink(): ProviderId | null {
  try {
    const p = sessionStorage.getItem(NEXT_LINK);
    sessionStorage.removeItem(NEXT_LINK);
    return p === "hardcover" || p === "trakt" ? p : null;
  } catch {
    return null;
  }
}

/** Outcomes of a provider link, reported back on /account by the OAuth callback. */
export function linkMessage(params: URLSearchParams): { ok: boolean; text: string } | null {
  const linked = params.get("linked");
  if (linked === "hardcover" || linked === "trakt") return { ok: true, text: `${LABEL[linked]} is connected.` };
  const reason = params.get("link");
  if (!reason) return null;
  const p = params.get("provider");
  const label = p === "trakt" ? "Trakt" : "Hardcover";
  const text: Record<string, string> = {
    taken: "That account is already connected. Sign in with it instead.",
    different: `This SwipeSort account is linked to a different ${label} account. Reconnect that one instead.`,
    switched: "You signed in as someone else while connecting. Try again.",
    expired: "That connection link expired. Try again.",
    denied: `Connecting was cancelled on ${label}. Nothing was shared.`,
    failed: `${label} didn't finish connecting. Try again.`,
    unavailable: `${label} isn't available right now.`,
  };
  return Object.hasOwn(text, reason) ? { ok: false, text: text[reason] } : null;
}

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

function DisplayName({ me }: { me: Me }) {
  const name = accountName(me);
  const fallback = automaticName(me);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  const close = () => {
    setEditing(false);
    setMessage(null);
    requestAnimationFrame(() => editRef.current?.focus());
  };
  const save = async (displayName: string | null) => {
    setSaving(true);
    setMessage(null);
    try {
      await patch<{ displayName: string | null }>("/api/account", { displayName });
      const refreshed = await loadMe(true).catch(() => null);
      if (refreshed) close();
      else setMessage("Name saved. Reload to see it.");
    } catch {
      setMessage("Couldn’t save your display name. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="account-name">
      {name && <p className="account-user">{name}</p>}
      {!editing ? (
        <button ref={editRef} type="button" className="btn ghost account-name-edit" onClick={() => { setDraft(name ?? ""); setMessage(null); setEditing(true); }}>
          {name ? "Edit display name" : "Set display name"}
        </button>
      ) : (
        <form className="account-name-form" onSubmit={(event) => { event.preventDefault(); if (!saving && draft.trim() && draft.trim() !== name) void save(draft.trim()); }} onKeyDown={(event) => { if (event.key === "Escape" && !saving) { event.preventDefault(); close(); } }}>
          <label htmlFor="display-name">Display name</label>
          <input className="input" ref={inputRef} id="display-name" value={draft} maxLength={60} onChange={(event) => setDraft(event.target.value)} disabled={saving} />
          {me.account.displayName != null && <p className="faint account-fine">Automatic name: {fallback ?? "Account"}</p>}
          <div className="account-name-actions">
            <button className="btn" type="submit" disabled={saving || !draft.trim() || draft.trim() === name}>Save</button>
            <button className="btn ghost" type="button" disabled={saving} onClick={close}>Cancel</button>
            {me.account.displayName != null && <button className="btn ghost" type="button" disabled={saving} onClick={() => void save(null)}>Use automatic name</button>}
          </div>
          {message && <p role="alert">{message}</p>}
        </form>
      )}
    </div>
  );
}

/** Dominant hand, saved to the account so every device and the app agree. */
function HandednessPicker({ me }: { me: Me }) {
  const saved = handednessOf(me);
  const [pending, setPending] = useState<Handedness | null>(null);
  const [error, setError] = useState<string | null>(null);
  // What the server accepted, until the refreshed account says the same.
  const [accepted, setAccepted] = useState<Handedness | null>(null);
  useEffect(() => setAccepted(null), [saved]);
  const current = pending ?? accepted ?? saved;
  const choose = async (hand: Handedness) => {
    if (hand === current || pending) return;
    setPending(hand);
    setError(null);
    try {
      await patch<{ handedness: Handedness }>("/api/account", { handedness: hand });
      setAccepted(hand);
      await loadMe(true).catch(() => null);
    } catch {
      setError("Couldn’t save your dominant hand. Try again.");
    } finally {
      setPending(null);
    }
  };
  return (
    <div className="account-hand">
      <p className="account-hand-label" id="acct-hand">
        Dominant hand
      </p>
      <div className="seg theme-seg" role="radiogroup" aria-labelledby="acct-hand">
        {(["left", "right"] as const).map((h) => (
          <label key={h} className="theme-opt">
            <input type="radio" name="handedness" value={h} checked={current === h} disabled={!!pending} onChange={() => void choose(h)} />
            <span className="theme-face">{h === "left" ? "Left" : "Right"}</span>
          </label>
        ))}
      </div>
      <p className="faint account-fine">Puts the close button on that side in Compare and Quick Tier.</p>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function Account() {
  const me = useMe();
  const sync = useSync();
  const traktSync = useTraktSync();
  const [confirm, setConfirm] = useState(false);
  const [verified, setVerified] = useState<ProviderId | null>(null);
  const meRef = useRef(me);
  meRef.current = me;
  const ready = !!me;
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    const m = linkMessage(new URLSearchParams(window.location.search));
    if (m) {
      setNotice(m);
      window.history.replaceState(null, "", window.location.pathname + window.location.hash);
    }
  }, []);

  // Deep links (#connections, #connection-trakt, #connection-hardcover) and the return from a fresh
  // sign-in: once the account has loaded, bring the row into view with its heading and focus it.
  useEffect(() => {
    if (!ready) return;
    const go = (initial: boolean) => {
      const next = initial && meRef.current?.account.recentAuth ? takeNextLink() : null;
      const id = next ? `connection-${next}` : window.location.hash.slice(1);
      if (!ANCHORS.has(id)) return;
      const el = document.getElementById(id);
      if (!el) return;
      el.scrollIntoView({ block: "start" });
      el.focus({ preventScroll: true });
      if (next) setVerified(next);
    };
    const frame = requestAnimationFrame(() => go(true));
    const onHash = () => go(false);
    window.addEventListener("hashchange", onHash);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("hashchange", onHash);
    };
  }, [ready]);

  const leave = async () => {
    await forgetAccount();
    resetStoreAccount();
    window.location.assign("/");
  };

  const signOut = async () => {
    setBusy(true);
    try {
      await post("/api/logout");
    } catch {
      /* the cookie may already be gone; leave anyway */
    }
    await leave();
  };

  const wipe = async () => {
    setBusy(true);
    setError(null);
    try {
      await del("/api/account");
      await leave();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete your data.");
      setBusy(false);
    }
  };

  const closeDialog = () => {
    if (busy) return;
    setConfirm(false);
    setTyped("");
    setError(null);
  };

  return (
    <div className="account">
      <header className="account-head">
        <div>
          <h1>Account</h1>
          {me && <DisplayName key={me.account.id} me={me} />}
        </div>
        <a className="account-method" href="/methodology">
          <BookOpen size={16} aria-hidden /> Methodology
        </a>
      </header>
      {notice && (
        <p className={`account-notice ${notice.ok ? "ok" : "bad"}`} role={notice.ok ? "status" : "alert"}>
          {notice.text}
        </p>
      )}

      <section className="account-sec" aria-labelledby="acct-look">
        <h2 id="acct-look">Appearance</h2>
        <div className="account-body">
          <ThemePicker />
          <p className="faint account-fine">System follows your device. Saved in this browser only.</p>
          {me && <HandednessPicker me={me} />}
          <InstallApp />
        </div>
      </section>

      {me && <SignInMethods me={me} />}

      <section className="account-sec account-anchor" id="connections" tabIndex={-1} aria-labelledby="acct-conn">
        <h2 id="acct-conn">Connections</h2>
        <div className="account-body">
          {me ? (
            <>
              {(["hardcover", "trakt"] as const).map((p) => (
                <ConnectionRow key={p} provider={p} me={me} sync={p === "hardcover" ? sync : traktSync} verified={verified === p} />
              ))}
              <p className="faint account-fine">Connections are read-only. SwipeSort never changes your data on these services.</p>
              <p className="faint account-fine">SwipeSort uses Trakt but is not endorsed or certified by Trakt.</p>
            </>
          ) : (
            <p className="muted">Loading…</p>
          )}
        </div>
      </section>

      <section className="account-sec" aria-labelledby="acct-keys">
        <h2 id="acct-keys">Keyboard shortcuts</h2>
        <div className="account-body keys">
          {KEYS.map((g) => (
            <div key={g.title} className="keys-group">
              <h3>{g.title}</h3>
              <dl>
                {g.rows.map(([k, label]) => (
                  <div key={label + k.join()}>
                    <dt>
                      {k.map((x, i) => (
                        <kbd key={i}>{x}</kbd>
                      ))}
                    </dt>
                    <dd>{label}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
      </section>

      <section className="account-sec" aria-labelledby="acct-data">
        <h2 id="acct-data">Privacy and data</h2>
        <div className="account-body">
          <p className="muted">
            Read the <a href="/privacy">privacy notes</a> or the <a href="/copyright">copyright and takedown policy</a>.
          </p>
          <div className="account-actions">
            <button className="btn" onClick={() => void signOut()} disabled={busy}>
              Sign out
            </button>
            <button className="btn danger" onClick={() => setConfirm(true)} disabled={busy}>
              Delete my SwipeSort data
            </button>
          </div>
        </div>
      </section>

      <Dialog open={confirm} onClose={closeDialog} label="Delete my SwipeSort data">
        <h2>Delete everything?</h2>
        <p className="muted">
          This permanently deletes your piles, judgments, public links, passkeys and our copies of your libraries, and revokes SwipeSort&apos;s access to Hardcover and Trakt. It never touches your data on those services. This can&apos;t be undone.
        </p>
        <label className="field">
          <span>
            Type <b>DELETE</b> to confirm
          </span>
          <input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} />
        </label>
        {error && <p className="account-error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button className="btn" onClick={closeDialog} disabled={busy}>
            Cancel
          </button>
          <button className="btn danger" onClick={() => void wipe()} disabled={busy || typed.trim() !== "DELETE"}>
            {busy ? "Deleting…" : "Delete my data"}
          </button>
        </div>
      </Dialog>
    </div>
  );
}

/**
 * Changing sign-in methods or connecting a service needs a recent sign-in; offer the linked methods to
 * sign in again. `next` is the service to come back to: its Connect action is focused on return.
 */
function Reauth({ me, text, next }: { me: Me; text?: string; next?: ProviderId }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const again = async () => {
    setBusy(true);
    setError(null);
    try {
      await runPasskey("login");
      rememberNextLink(next);
      await loadMe(true);
      window.location.reload();
    } catch (e) {
      setError(e instanceof PasskeyError ? e.message : "The passkey didn't work. Try again.");
      setBusy(false);
    }
  };
  const providers = (["hardcover", "trakt"] as const).filter((p) => me.connections[p].connected && me.connections[p].available);
  return (
    <div className="account-reauth" role="note">
      <p>{text ?? "To add or remove a sign-in method or connect a service, sign in again first."} This proves it&apos;s still you.</p>
      <div className="account-actions">
        {me.passkeys.length > 0 && (
          <button className="btn small" onClick={() => void again()} disabled={busy}>
            <KeyRound size={14} aria-hidden /> Sign in again with a passkey
          </button>
        )}
        {providers.map((p) => (
          <a key={p} className="btn small" href={signInPath(p, "/account")} onClick={onSignInClick(p, "/account", () => rememberNextLink(next))}>
            Sign in again with {LABEL[p]}
          </a>
        ))}
      </div>
      {error && (
        <p className="account-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function SignInMethods({ me }: { me: Me }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsReauth, setNeedsReauth] = useState(false);
  const fail = (e: unknown) => {
    if (e instanceof PasskeyError && e.code === "reauth") setNeedsReauth(true);
    setError(e instanceof Error ? e.message : "That didn't work. Try again.");
  };
  const add = async () => {
    setBusy("add");
    setError(null);
    try {
      await runPasskey("add");
      await loadMe(true);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };
  const remove = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      await removePasskey(id);
      await loadMe(true);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };
  const providers = (["hardcover", "trakt"] as const).filter((p) => me.connections[p].connected);
  const methods = me.passkeys.length + providers.length;
  return (
    <section className="account-sec" aria-labelledby="acct-signin">
      <h2 id="acct-signin">Sign-in methods</h2>
      <div className="account-body">
        <p className="muted">Each of these opens this same account. Keep at least two so losing one doesn&apos;t lock you out: a lost passkey that is your only way in can&apos;t be recovered.</p>
        {(!me.account.recentAuth || needsReauth) && <Reauth me={me} />}
        <ul className="account-methods">
          {me.passkeys.map((k, i) => (
            <li key={k.id}>
              <div>
                <b>
                  <KeyRound size={14} aria-hidden /> Passkey {me.passkeys.length > 1 ? i + 1 : ""}
                </b>
                <p className="muted">
                  Added {fmtDate(k.createdAt)}
                  {k.lastUsedAt ? ` · last used ${ago(k.lastUsedAt)}` : ""}
                </p>
              </div>
              <button
                className="btn small"
                onClick={() => void remove(k.id)}
                disabled={!!busy || methods <= 1}
                title={methods <= 1 ? "Your only sign-in method can't be removed" : undefined}
                aria-label={`Remove passkey ${me.passkeys.length > 1 ? i + 1 : ""}`.trim()}
              >
                {busy === k.id ? "Removing…" : "Remove"}
              </button>
            </li>
          ))}
          {providers.map((p) => (
            <li key={p}>
              <div>
                <b>{LABEL[p]}</b>
                <p className="muted">{me.connections[p].username ?? "Connected"} · manage under Connections</p>
              </div>
            </li>
          ))}
        </ul>
        <div className="account-actions">
          <button className="btn" onClick={() => void add()} disabled={!!busy}>
            <KeyRound size={15} aria-hidden /> {busy === "add" ? "Waiting for passkey…" : "Add a passkey"}
          </button>
        </div>
        {error && (
          <p className="account-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}

function ConnectionRow({ provider, me, sync, verified }: { provider: ProviderId; me: Me; sync: SyncDriver; verified: boolean }) {
  const c: Connection = me.connections[provider];
  const label = LABEL[provider];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  // The server asked for a fresh sign-in, even if this page still thought the last one was recent.
  const [reauth, setReauth] = useState<"connect" | "disconnect" | null>(null);
  const connectRef = useRef<HTMLButtonElement>(null);
  const others = me.passkeys.length + (["hardcover", "trakt"] as const).filter((p) => p !== provider && me.connections[p].connected).length;
  // Never linked or disconnected by the owner, on a server where the service is configured.
  const linkable = c.available && (c.state === "none" || c.state === "disconnected");
  const verb = c.state === "disconnected" ? "Reconnect" : "Connect";
  const proof = linkable && (!me.account.recentAuth || reauth === "connect") ? "connect" : reauth === "disconnect" && c.connected ? "disconnect" : null;

  // Back from a fresh sign-in made for this service: its Connect action is the obvious next step.
  useEffect(() => {
    if (verified) connectRef.current?.focus();
  }, [verified]);

  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      // The page moves on to the provider, or stays when the user backs out of the system sheet.
      if ((await linkProvider(provider)) === "cancelled") setBusy(false);
    } catch (e) {
      if (e instanceof ApiError && e.code === "reauth") setReauth("connect");
      else setError(e instanceof Error ? e.message : `Couldn't connect ${label}.`);
      setBusy(false);
    }
  };
  const disconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      await api("DELETE", `/api/account/link/${provider}`, { confirmed: true });
      setConfirm(false);
      setReauth(null);
      await loadMe(true);
    } catch (e) {
      if (e instanceof ApiError && e.code === "reauth") {
        setConfirm(false);
        setReauth("disconnect");
      } else setError(e instanceof Error ? e.message : `Couldn't disconnect ${label}.`);
    } finally {
      setBusy(false);
    }
  };

  const status =
    c.state === "connected"
      ? `Connected${c.username ? ` as ${c.username}` : ""}`
      : c.state === "reconnect"
        ? `SwipeSort lost access${c.username ? ` to ${c.username}` : ""}. Your piles are safe; reconnect the same ${label} account to sync again.`
        : c.state === "disconnected"
          ? `Disconnected. Your piles and imported library stay here; reconnect the same ${label} account to resume.`
          : c.available
            ? "Not connected"
            : "Not configured on this server";
  const noun = provider === "hardcover" ? "books" : "items";
  const syncLine = c.connected ? (sync.running ? `Importing… ${sync.status?.run?.fetched ?? 0} ${noun} so far` : c.lastSyncedAt ? `Last synced ${ago(c.lastSyncedAt)}` : "Not synced yet") : null;
  const syncError = c.connected && sync.error && !sync.running ? (sync.error === "reconnect" ? "reconnect needed" : sync.error) : null;
  const anchor = `connection-${provider}`;

  return (
    <div className="account-conn account-anchor" id={anchor} tabIndex={-1} role="group" aria-labelledby={`${anchor}-h`}>
      <div className="account-row">
        <div>
          <h3 id={`${anchor}-h`}>{DESCRIBE[provider]}</h3>
          <p className={c.state === "reconnect" ? "account-error" : "muted"}>{status}</p>
          {!c.available && c.state !== "none" && <p className="muted">Not configured on this server</p>}
          {syncLine && <p className="muted">{syncLine}</p>}
          {syncError && <p className="account-error">Sync stopped: {syncError}</p>}
        </div>
        <div className="account-actions inline">
          {c.state === "reconnect" && c.available && (
            <a className="btn small brass" href={signInPath(provider, "/account")} onClick={onSignInClick(provider, "/account")}>
              Reconnect {label}
            </a>
          )}
          {c.state === "connected" && c.available && (
            <button className="btn small" onClick={() => void sync.start()} disabled={sync.running}>
              <RefreshCw size={14} className={sync.running ? "spin" : undefined} /> Sync now
            </button>
          )}
          {linkable && !proof && (
            <button ref={connectRef} className={`btn small${verified ? " primary" : ""}`} onClick={() => void connect()} disabled={busy}>
              {verb} {label}
            </button>
          )}
          {c.connected && (
            <button className="btn small" onClick={() => setConfirm(true)} disabled={busy}>
              Disconnect
            </button>
          )}
        </div>
      </div>
      {!c.available && (
        <details className="account-setup">
          <summary>{label} setup</summary>
          <p className="muted">
            {label} isn&apos;t configured on this server. Whoever runs it needs to {SETUP[provider]}, then restart SwipeSort. Your account and piles stay as they are.
          </p>
        </details>
      )}
      {verified && linkable && !proof && (
        <p className="account-next" role="status">
          You&apos;re verified. Press {verb} {label} to finish.
        </p>
      )}
      {proof && <Reauth me={me} next={proof === "connect" ? provider : undefined} text={`Verify your sign-in to ${proof === "connect" ? verb.toLowerCase() : "disconnect"} ${label}.`} />}
      {error && !confirm && (
        <p className="account-error" role="alert">
          {error}
        </p>
      )}
      <Dialog open={confirm} onClose={() => !busy && (setConfirm(false), setError(null))} label={`Disconnect ${label}`}>
        <h2>Disconnect {label}?</h2>
        <p className="muted">
          SwipeSort stops syncing and deletes its access to your {label} account. Your piles, rankings and the library already imported stay here, and you can reconnect the same {label} account later to resume. Until then you can&apos;t sign in with {label}.
        </p>
        {others === 0 && <p className="account-error">{label} is your only way to sign in. Add a passkey first.</p>}
        {error && (
          <p className="account-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button className="btn" onClick={() => (setConfirm(false), setError(null))} disabled={busy}>
            Cancel
          </button>
          <button className="btn danger" onClick={() => void disconnect()} disabled={busy || others === 0}>
            {busy ? "Disconnecting…" : `Disconnect ${label}`}
          </button>
        </div>
      </Dialog>
    </div>
  );
}
