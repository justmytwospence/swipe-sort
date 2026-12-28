import { redirect } from "next/navigation";
import { Suspense } from "react";
import { pageAccount } from "@/server/page-auth";
import { Shell } from "@/ui/Shell";
import { UpdateImport } from "@/ui/UpdateImport";

export const dynamic = "force-dynamic";

export default async function UpdateImportPage({ params }: { params: Promise<{ id: string }> }) {
  const a = await pageAccount();
  if (!a) redirect("/");
  const { id } = await params;
  return (
    <Shell>
      <Suspense fallback={null}>
        <UpdateImport id={id} />
      </Suspense>
    </Shell>
  );
}
