import { redirect } from "next/navigation";
import { Suspense } from "react";
import { pageAccount } from "@/server/page-auth";
import { Shell } from "@/ui/Shell";
import { ShelfEditor } from "@/ui/ShelfEditor";

export const dynamic = "force-dynamic";

export default async function EditShelfPage({ params }: { params: Promise<{ id: string }> }) {
  const a = await pageAccount();
  if (!a) redirect("/");
  const { id } = await params;
  return (
    <Shell>
      <Suspense fallback={null}>
        <ShelfEditor mode="edit" shelfId={id} />
      </Suspense>
    </Shell>
  );
}
