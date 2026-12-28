import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { availability } from "@/server/config";
import { pageAccount } from "@/server/page-auth";
import { publicTemplate, savedPile } from "@/server/pile-templates";
import { TemplatePage } from "@/ui/Guest";

export const dynamic = "force-dynamic";

// Generic on purpose, like a shared pile's: never its title or contents.
export const metadata: Metadata = { title: "Rank a pile on SwipeSort", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const found = await publicTemplate(token);
  if (!found) notFound();
  const account = await pageAccount();
  return <TemplatePage token={token} version={found.version} template={found.template} signedIn={!!account} saved={account && (await savedPile(account.id, token, found.version))} available={availability()} />;
}
