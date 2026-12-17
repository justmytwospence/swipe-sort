"use client";
import { useEffect, useState } from "react";
import { BookOpen, KeyRound, RefreshCw } from "lucide-react";
import { api, ApiError, del, post } from "@/client/api";
import { loadMe, useMe, useSync, type Connection, type Me, type ProviderId } from "@/client/library";
import { removePasskey, runPasskey, PasskeyError } from "@/client/passkeys";
import { forgetAccount } from "@/client/pending";
import { resetStoreAccount } from "@/client/store";
import { Dialog } from "./primitives";
import { ago } from "./Shell";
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
    title: "Pile",
    rows: [
      [["C"], "Continue"],
      [["1", "2", "3", "4"], "Switch views"],
      [["/"], "Search"],
    ],
  },
];

const LABEL: Record<ProviderId, string> = { hardcover: "Hardcover", trakt: "Trakt" };
const START: Record<ProviderId, string> = { hardcover: "/api/auth/start?return=/account", trakt: "/api/auth/trakt/start?return=/account" };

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

export function Account() {
  const me = useMe();
  const sync = useSync();
  const [confirm, setConfirm] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    const m = linkMessage(new URLSearchParams(window.location.search));
    if (m) {
      setNotice(m);
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, []);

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
          <p className="account-user">{me?.account.username ?? "…"}</p>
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
        </div>
      </section>

      {me && <SignInMethods me={me} />}

      <section className="account-sec" aria-labelledby="acct-conn">
        <h2 id="acct-conn">Connections</h2>
        <div className="account-body">
          {me ? (
            <>
              {(["hardcover", "trakt"] as const).map((p) =>
                me.connections[p].available || me.connections[p].state !== "none" ? <ConnectionRow key={p} provider={p} me={me} sync={p === "hardcover" ? sync : null} /> : null,
              )}
              <p className="faint account-fine">Connections are read-only. SwipeSort never changes your data on these services.</p>
              {(me.connections.trakt.available || me.connections.trakt.state !== "none") && <p className="faint account-fine">SwipeSort uses Trakt but is not endorsed or certified by Trakt.</p>}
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

/** Changing sign-in methods needs a recent sign-in; offer the linked methods to sign in again. */
function Reauth({ me }: { me: Me }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const again = async () => {
    setBusy(true);
    setError(null);
    try {
      await runPasskey("login");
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
      <p>To add or remove a sign-in method or connect a service, sign in again first. This proves it&apos;s still you.</p>
      <div className="account-actions">
        {me.passkeys.length > 0 && (
          <button className="btn small" onClick={() => void again()} disabled={busy}>
            <KeyRound size={14} aria-hidden /> Sign in again with a passkey
          </button>
        )}
        {providers.map((p) => (
          <a key={p} className="btn small" href={START[p]}>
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

function ConnectionRow({ provider, me, sync }: { provider: ProviderId; me: Me; sync: ReturnType<typeof useSync> | null }) {
  const c: Connection = me.connections[provider];
  const label = LABEL[provider];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const others = me.passkeys.length + (["hardcover", "trakt"] as const).filter((p) => p !== provider && me.connections[p].connected).length;

  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      const { url } = await post<{ url: string }>(`/api/account/link/${provider}`, {});
      window.location.assign(url);
    } catch (e) {
      setError(e instanceof ApiError && e.code === "reauth" ? `Sign in again (above) before connecting ${label}.` : e instanceof Error ? e.message : `Couldn't connect ${label}.`);
      setBusy(false);
    }
  };
  const disconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      await api("DELETE", `/api/account/link/${provider}`, { confirmed: true });
      setConfirm(false);
      await loadMe(true);
    } catch (e) {
      setError(e instanceof ApiError && e.code === "reauth" ? `Sign in again (above) before disconnecting ${label}.` : e instanceof Error ? e.message : `Couldn't disconnect ${label}.`);
    } finally {
      setBusy(false);
    }
  };

  const status =
    c.state === "connected"
      ? `Connected${c.username ? ` as ${c.username}` : ""}`
      : c.state === "reconnect"
        ? `SwipeSort lost access${c.username ? ` to ${c.username}` : ""}. Your piles are safe; reconnect to sync again.`
        : c.state === "disconnected"
          ? `Disconnected. Your piles and imported library stay here; reconnect the same ${label} account to resume.`
          : c.available
            ? "Not connected"
            : "Not available right now";
  const syncLine =
    provider === "hardcover" && sync && c.connected
      ? sync.running
        ? `Importing… ${sync.status?.run?.fetched ?? 0} books so far`
        : c.lastSyncedAt
          ? `Last synced ${ago(c.lastSyncedAt)}`
          : "Not synced yet"
      : c.connected && c.lastSyncedAt
        ? `Last synced ${ago(c.lastSyncedAt)}`
        : null;
  const syncError = provider === "hardcover" && sync?.error && !sync.running ? (sync.error === "reconnect" ? "reconnect needed" : sync.error) : null;

  return (
    <div className="account-conn">
      <div className="account-row">
        <div>
          <b>{label}</b>
          <p className={c.state === "reconnect" ? "account-error" : "muted"}>{status}</p>
          {syncLine && (
            <p className="muted">
              {syncLine}
              {syncError ? ` · ${syncError}` : ""}
            </p>
          )}
        </div>
        <div className="account-actions inline">
          {c.state === "reconnect" && c.available && (
            <a className="btn small brass" href={START[provider]}>
              Reconnect {label}
            </a>
          )}
          {provider === "hardcover" && sync && c.state === "connected" && (
            <button className="btn small" onClick={() => void sync.start()} disabled={sync.running}>
              <RefreshCw size={14} className={sync.running ? "spin" : undefined} /> Sync now
            </button>
          )}
          {(c.state === "none" || c.state === "disconnected") && c.available && (
            <button className="btn small" onClick={() => void connect()} disabled={busy}>
              {c.state === "disconnected" ? `Reconnect ${label}` : `Connect ${label}`}
            </button>
          )}
          {c.connected && (
            <button className="btn small" onClick={() => setConfirm(true)} disabled={busy}>
              Disconnect
            </button>
          )}
        </div>
      </div>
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
