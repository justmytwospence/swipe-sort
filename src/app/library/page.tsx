import { redirect } from "next/navigation";
import { pageAccount } from "@/server/page-auth";
import { Library } from "@/ui/Library";
import { Shell } from "@/ui/Shell";

export const dynamic = "force-dynamic";

export default async function LibraryPage() {
  const a = await pageAccount();
  if (!a) redirect("/");
  return (
    <Shell>
      <Library />
    </Shell>
  );
}
