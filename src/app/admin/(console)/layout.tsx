import { AdminQueryProvider } from "@/components/admin/admin-query-provider";
import { redirect } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { AdminNavigation } from "@/components/admin/navigation";
import { SidebarCount } from "@/components/admin/governance-counts";
import { AdminBrand, AdminNotConfigured, AdminTopbar } from "@/components/admin/chrome";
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
      <div className="admin-workspace">
        <AdminNavigation isAdmin={identity.role === "admin"} brand={<AdminBrand />} badges={{
          "/admin/reports": <Suspense fallback={null}><SidebarCount queue="reports" /></Suspense>,
          "/admin/feedback": <Suspense fallback={null}><SidebarCount queue="feedback" /></Suspense>,
        }} />
        <div className="admin-main">
          <AdminTopbar identity={identity} />
          <main id="admin-main" tabIndex={-1} className="admin-shell">{children}</main>
        </div>
      </div>
    </AdminQueryProvider>
  );
}
