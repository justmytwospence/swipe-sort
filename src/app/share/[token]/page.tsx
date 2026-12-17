import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getConfig } from "@/server/config";
import { publicSnapshot } from "@/server/shares";
import { PublicShelf } from "@/ui/PublicShelf";

export const dynamic = "force-dynamic";

// Generic on purpose: never put a shelf's title or contents in metadata.
export async function generateMetadata(): Promise<Metadata> {
  return { title: "A pile on SwipeSort", robots: { index: false, follow: false }, referrer: "no-referrer" };
}

export default async function SharePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const shelf = await publicSnapshot(token);
  if (!shelf) notFound();
  let takedownEmail: string | null = null;
  try {
    takedownEmail = getConfig().takedownEmail;
  } catch {
    /* unconfigured */
  }
  return <PublicShelf shelf={shelf} takedownEmail={takedownEmail} poster={(id) => `/api/share/${token}/artwork/${id}`} />;
}
