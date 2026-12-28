import type { Metadata } from "next";
import { availability } from "@/server/config";
import { pageAccount } from "@/server/page-auth";
import { SaveGuestPage } from "@/ui/Guest";
import { signinMessage } from "@/ui/signinMessage";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Save your ranking", robots: { index: false, follow: false }, referrer: "no-referrer" };

/** After signing in with a service. The page has no idea which template this is about; the browser does. */
export default async function Page({ searchParams }: { searchParams: Promise<{ signin?: string; provider?: string }> }) {
  const { signin, provider } = await searchParams;
  return <SaveGuestPage signedIn={!!(await pageAccount())} available={availability()} notice={signinMessage(signin, provider)} />;
}
