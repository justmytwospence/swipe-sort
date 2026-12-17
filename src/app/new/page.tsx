import { redirect } from "next/navigation";
import { Suspense } from "react";
import { pageAccount } from "@/server/page-auth";
import { Shell } from "@/ui/Shell";
import { ShelfEditor } from "@/ui/ShelfEditor";

export const dynamic = "force-dynamic";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** New pile. `?type=movie|show|season|episode|item` picks what it compares; `?template=` is always books. */
export default async function NewShelfPage({ searchParams }: { searchParams: Promise<{ template?: string | string[]; type?: string | string[] }> }) {
  const a = await pageAccount();
  if (!a) redirect("/");
  const { template, type } = await searchParams;
  return (
    <Shell>
      <Suspense fallback={null}>
        <ShelfEditor mode="create" templateId={first(template)} type={first(template) ? "book" : first(type)} />
      </Suspense>
    </Shell>
  );
}
