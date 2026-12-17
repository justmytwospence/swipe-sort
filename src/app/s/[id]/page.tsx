import { redirect } from "next/navigation";
import { Suspense } from "react";
import { pageAccount } from "@/server/page-auth";
import { ShelfPage } from "@/ui/Shelf";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  if (!(await pageAccount())) redirect("/");
  const { id } = await params;
  return (
    <Suspense>
      <ShelfPage id={id} />
    </Suspense>
  );
}
