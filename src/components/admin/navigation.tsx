"use client";

import Link from "next/link";
import DashboardIcon from "kubai-icons/icons/layout-dashboard";
import PackageIcon from "kubai-icons/icons/package";
import ShieldIcon from "kubai-icons/icons/shield";
import ActivityIcon from "kubai-icons/icons/activity";
import SettingsIcon from "kubai-icons/icons/settings";
import { usePathname } from "next/navigation";
import { useState } from "react";

import { createAdminIcon } from "./animated-icon";

const Dashboard = createAdminIcon(DashboardIcon);
const Package = createAdminIcon(PackageIcon);
const Shield = createAdminIcon(ShieldIcon);
const Activity = createAdminIcon(ActivityIcon);
const Settings = createAdminIcon(SettingsIcon);

const groups = [
  { label: "插件目录", icon: Package, links: [
    { href: "/admin/plugins", label: "插件管理" },
    { href: "/admin/categories", label: "分类管理" },
    { href: "/admin/candidates", label: "插件审核" },
    { href: "/admin/groups", label: "套件与分组" },
  ] },
  { label: "社区治理", icon: Shield, links: [
    { href: "/admin/feedback", label: "社区反馈" },
    { href: "/admin/reports", label: "社区审核" },
  ] },
  { label: "发布与运维", icon: Activity, links: [
    { href: "/admin/updates", label: "插件更新" },
    { href: "/admin/releases", label: "目录发布" },
    { href: "/admin/tasks", label: "采集任务" },
  ] },
  { label: "系统管理", icon: Settings, adminOnly: true, links: [
    { href: "/admin/users", label: "用户管理" },
    { href: "/admin/audit", label: "审计日志" },
  ] },
];

export function AdminNavigation({ isAdmin }: { isAdmin: boolean }) {
  const path = usePathname();
  const [expanded, setExpanded] = useState(false);
  const matches = (href: string) => path === href || (href !== "/admin" && path.startsWith(href + "/"));
  const close = () => setExpanded(false);
  return (
    <div className="admin-sidebar">
      <button type="button" className="admin-menu-toggle" aria-expanded={expanded} aria-controls="admin-menu"
        onClick={() => setExpanded(value => !value)}>
        后台菜单<span className="admin-menu-chevron" aria-hidden="true" />
      </button>
      <nav id="admin-menu" className="admin-nav" aria-label="后台导航" data-expanded={expanded}>
        <Link href="/admin" className="admin-nav-overview" aria-current={matches("/admin") ? "page" : undefined} onNavigate={close}><Dashboard size={17} trigger="parent" aria-hidden="true" />概览</Link>
        {groups.filter(group => isAdmin || !group.adminOnly).map(group => {
          const Icon = group.icon;
          const active = group.links.some(link => matches(link.href));
          return <details key={group.label} open data-active={active}>
            <summary><span className="admin-nav-label"><Icon size={17} trigger="parent" aria-hidden="true" />{group.label}</span><span className="admin-menu-chevron" aria-hidden="true" /></summary>
            <ul>
              {group.links.map(link => <li key={link.href}>
                <Link href={link.href} aria-current={matches(link.href) ? "page" : undefined} onNavigate={close}>{link.label}</Link>
              </li>)}
            </ul>
          </details>;
        })}
      </nav>
    </div>
  );
}
