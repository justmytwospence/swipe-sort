import { isProvider, sourceSpec } from "@/domain/registry";

/** Sign-in outcomes reported back by the OAuth callbacks, worded for the provider that was used. */
export function signinMessage(signin: string | undefined, provider: string | undefined): string | null {
  const label = sourceSpec(isProvider(provider) ? provider : "hardcover").label;
  const messages: Record<string, string> = {
    denied: `Sign-in was cancelled on ${label}. Nothing was shared.`,
    expired: "That sign-in link expired. Try again.",
    failed: `${label} sign-in didn't complete. Try again.`,
    disconnected: `That ${label} account was disconnected from SwipeSort. Sign in another way, then reconnect it from Account.`,
    unavailable: `${label} sign-in isn't available right now.`,
  };
  return signin && Object.hasOwn(messages, signin) ? messages[signin] : null;
}
