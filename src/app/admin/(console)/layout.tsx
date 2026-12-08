import { AdminQueryProvider } from "@/components/admin/admin-query-provider";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AdminNavigation } from "@/components/admin/navigation";
import { AdminNotConfigured, AdminTopbar } from "@/components/admin/chrome";
import { adminConfigured, safeAdminNext } from "@/server/admin/config";
import { adminCurrentPath, adminPageIdentity } from "@/server/admin/page";

export const dynamic = "force-dynamic";

export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  if (!adminConfigured()) return <AdminNotConfigured />;
  const identity = await adminPageIdentity();
  const path = await adminCurrentPath();
  if (!identity) redirect("/admin/login?next=" + encodeURIComponent(safeAdminNext(path)));
  return (
    <AdminQueryProvider key={identity.id + ":" + identity.role}>
      <a className="skip-link" href="#admin-main">跳到正文</a>
      <AdminTopbar identity={identity} />
      <div className="admin-workspace">
        <AdminNavigation isAdmin={identity.role === "admin"} />
        <main id="admin-main" tabIndex={-1} className="admin-shell admin-main">{children}</main>
      </div>
    </AdminQueryProvider>
  );
}
