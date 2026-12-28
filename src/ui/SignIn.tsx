"use client";
import { useState } from "react";
import { runPasskey, PasskeyError, type PasskeyPurpose } from "@/client/passkeys";
import { onSignInClick, signInPath } from "@/client/signin";
import { PROVIDER_IDS, sourceSpec } from "@/domain/registry";
import { Dialog } from "./primitives";
import "./landing.css";

export type Available = { hardcover: boolean; trakt: boolean };

type Props = {
  title: string;
  open: boolean;
  onClose: () => void;
  available: Available;
  /** After a passkey, which stays on this page. A service comes back to `returnTo` instead. */
  onSignedIn: () => void;
  returnTo?: string;
  /** Before leaving for a service. */
  onLeave?: () => void;
};

/** One compact sign-in dialog: passkeys first, then each configured service. */
export function SignInDialog({ title, open, onClose, available, onSignedIn, returnTo, onLeave }: Props) {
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
      onSignedIn();
    } catch (e) {
      setError(e instanceof PasskeyError ? e.message : "The passkey didn't work. Try again.");
      setBusy(null);
    }
  };
  return (
    <Dialog open={open} onClose={close} label={title}>
      <div className="signin">
        <h2>{title}</h2>
        <p className="muted">New here? Create a passkey or continue with a service, and your account is made the first time. Coming back? Use the same method again.</p>
        <div className="signin-options">
          <button className="btn primary" onClick={() => void passkey("login")} disabled={!!busy}>
            {busy === "login" ? "Waiting for passkey…" : "Sign in with a passkey"}
          </button>
          <button className="btn" onClick={() => void passkey("create")} disabled={!!busy}>
            {busy === "create" ? "Waiting for passkey…" : "Create a passkey"}
          </button>
          {PROVIDER_IDS.filter((id) => available[id]).map((id) => (
            <a key={id} className="btn" href={signInPath(id, returnTo)} onClick={onSignInClick(id, returnTo, onLeave)} aria-disabled={!!busy || undefined}>
              Continue with {sourceSpec(id).label}
            </a>
          ))}
        </div>
        {error && (
          <p className="signin-error" role="alert">
            {error}
          </p>
        )}
        <p className="faint signin-fine">
          Link more services and sign-in methods later from Account; they all open the same piles. A passkey that is your only way in can&apos;t be recovered if you lose it, so add a second passkey or link a service.
        </p>
        {available.trakt && <p className="faint signin-fine">{sourceSpec("trakt").attribution}</p>}
      </div>
    </Dialog>
  );
}
