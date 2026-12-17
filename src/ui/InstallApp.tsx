"use client";
import { promptInstall, useInstallState } from "@/client/install";

/** A quiet install row: the browser's prompt where there is one, Add to Home Screen steps on iOS. Hidden once installed. */
export function InstallApp() {
  const state = useInstallState();
  if (state === "standalone" || state === "none") return null;
  return (
    <div className="account-install">
      {state === "prompt" ? (
        <button type="button" className="btn" onClick={() => void promptInstall()}>
          Install the app
        </button>
      ) : (
        <p className="faint account-fine">Install the app: tap Share, then Add to Home Screen.</p>
      )}
    </div>
  );
}
