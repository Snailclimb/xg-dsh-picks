import logo from "../../../public/brand/logo.png";
import { BrandName } from "@/components/brand-logo";
import type { ReactNode } from "react";
import Link from "next/link";
import type { AdminIdentity } from "@/server/admin/auth";
import { AccountMenu, AdminBreadcrumbs } from "./navigation";
import { AdminBadge } from "./primitives";
import { LogoutButton } from "./logout-button";

const roleLabel = { admin: "管理员", editor: "编辑" } as const;

export function AdminBrand() {
  return (
    <Link className="admin-brand" href="/admin">
      <span className="admin-brand-mark" aria-hidden="true">{/* eslint-disable-next-line @next/next/no-img-element -- Keep the admin brand free of inline styles. */}
        <img src={logo.src} width={30} height={30} alt="" /></span>
      <BrandName /><span className="admin-brand-label">后台</span>
    </Link>
  );
}

export function AdminTopbar({ identity }: { identity: AdminIdentity }) {
  return (
    <header className="admin-topbar">
      <AdminBreadcrumbs />
      <div className="admin-account">
        <Link className="admin-topbar-link" href="/">返回站点</Link>
        <AccountMenu>
          <div className="admin-account-user">
            <strong>{identity.name}</strong>
            <AdminBadge tone="info">{roleLabel[identity.role]}</AdminBadge>
            <span className="admin-meta">@{identity.username}</span>
          </div>
          <Link className="admin-topbar-link" href="/admin/account">修改密码</Link>
          <LogoutButton />
        </AccountMenu>
      </div>
    </header>
  );
}

export function AdminPageHead({ title, subtitle, actions, breadcrumb }: { title: string; subtitle?: ReactNode; actions?: ReactNode; breadcrumb?: ReactNode }) {
  return (
    <div className="admin-page-head">
      <div>
        {breadcrumb && <div className="admin-meta">{breadcrumb}</div>}
        <h1 className="admin-title">{title}</h1>
        {subtitle ? <p className="admin-subtitle">{subtitle}</p> : null}
      </div>
      {actions}
    </div>
  );
}

export function AdminEmpty({ title, children }: { title: string; children: ReactNode }) {
  return <div className="admin-empty"><strong>{title}</strong>{children}</div>;
}

export function AdminForbidden() {
  return (
    <div className="admin-shell">
      <AdminPageHead title="没有访问权限" />
      <AdminEmpty title="此页面需要管理员角色">
        当前账号是编辑。概览、插件和候选页面仍然可用；发布、审计与用户管理仅限管理员。
      </AdminEmpty>
    </div>
  );
}

export function AdminNotConfigured() {
  return (
    <div className="admin-shell">
      <AdminPageHead title="后台尚未配置" />
      <div className="admin-stack">
        <AdminEmpty title="需要的本机环境变量">
          ADMIN_AUTH_URL、ADMIN_AUTH_SECRET（至少 32 位）和 DATABASE_URL。把配置写入权限为 0600 的本机环境文件，重启服务后重试。
        </AdminEmpty>
        <AdminEmpty title="首次初始化">
          首位管理员需在宿主机终端交互初始化，密码输入不回显；重复运行不会创建第二个管理员。
        </AdminEmpty>
        <p className="admin-meta">当前配置是无效的。后台不会退回到站点会话或默认密钥。</p>
      </div>
    </div>
  );
}
