import Link from "next/link";
import { AdminBrand, AdminNotConfigured } from "@/components/admin/chrome";
import { SetupPasswordForm } from "@/components/admin/setup-form";
import { adminConfigured } from "@/server/admin/config";

export const dynamic = "force-dynamic";

export default function SetupPage() {
  if (!adminConfigured()) return <AdminNotConfigured />;
  return (
    <main className="admin-login-wrap">
      <div className="admin-login-card">
        <AdminBrand />
        <h1 className="admin-login-title">设置后台密码</h1>
        <p className="admin-subtitle">粘贴维护者线下交付的一次性设置凭证。</p>
        <SetupPasswordForm />
        <p className="admin-meta admin-login-meta">
          <Link className="admin-link" href="/admin/login">已有密码，返回登录</Link>
        </p>
      </div>
    </main>
  );
}
