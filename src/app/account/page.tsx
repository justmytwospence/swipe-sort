import { redirect } from "next/navigation";
import { pageAccount } from "@/server/page-auth";
import { Account } from "@/ui/Account";
import { Shell } from "@/ui/Shell";

export const dynamic = "force-dynamic";
export const metadata = { title: "Account" };

export default async function AccountPage() {
  if (!(await pageAccount())) redirect("/");
  return (
    <Shell>
      <div className="page">
        <div className="page-inner">
          <Account />
        </div>
      </div>
    </Shell>
  );
}
