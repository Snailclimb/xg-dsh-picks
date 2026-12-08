import Link from "next/link";
import { redirect } from "next/navigation";
import { AdminBrand, AdminNotConfigured } from "@/components/admin/chrome";
import { LoginForm } from "@/components/admin/login-form";
import { adminConfigured, adminOrigin, safeAdminNext } from "@/server/admin/config";
import { adminPageIdentity } from "@/server/admin/page";

export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const params = await searchParams;
  const next = safeAdminNext(typeof params.next === "string" ? params.next : null);
  if (!adminConfigured()) return <AdminNotConfigured />;

  const identity = await adminPageIdentity("/admin/login");
  if (identity) redirect(next);

  return (
    <main className="admin-login-wrap">
      <div className="admin-login-card">
        <AdminBrand />
        <h1 className="admin-login-title">后台登录</h1>
        <p className="admin-subtitle">使用独立的用户名和密码。首个管理员由本机 CLI 创建。</p>
        <LoginForm next={next} />
        <p className="admin-meta admin-login-meta">
          后台地址 {adminOrigin()}
          <br />
          <Link className="admin-link" href="/admin/setup">收到一次性设置凭证？设置后台密码</Link>
          <br />
          <Link className="admin-link" href="/">返回公开站点</Link>
        </p>
      </div>
    </main>
  );
}
