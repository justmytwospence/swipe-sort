import { availability } from "@/server/config";
import { pageAccount } from "@/server/page-auth";
import { Landing } from "@/ui/Landing";
import { Shell } from "@/ui/Shell";
import { Shelves } from "@/ui/Shelves";

export const dynamic = "force-dynamic";

export default async function Home({ searchParams }: { searchParams: Promise<{ signin?: string; provider?: string }> }) {
  const account = await pageAccount();
  if (!account) {
    const { signin, provider } = await searchParams;
    return <Landing signin={signin} provider={provider} available={availability()} />;
  }
  return (
    <Shell>
      <Shelves />
    </Shell>
  );
}
