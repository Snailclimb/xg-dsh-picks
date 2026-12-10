"use client";

import Link from "next/link";
import DashboardIcon from "kubai-icons/icons/layout-dashboard";
import PackageIcon from "kubai-icons/icons/package";
import ShieldIcon from "kubai-icons/icons/shield";
import ActivityIcon from "kubai-icons/icons/activity";
import SettingsIcon from "kubai-icons/icons/settings";
import { reportView, reportViews } from "@/lib/admin-reports";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";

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

export function AdminBreadcrumbs() {
  const path = usePathname();
  const query = useSearchParams();
  const group = groups.find(group => group.links.some(link => path === link.href || path.startsWith(link.href + "/")));
  const section = group?.links.find(link => path === link.href || path.startsWith(link.href + "/"));
  const detail = section && path !== section.href;
  const view = path === "/admin/reports" ? reportViews[reportView(query.get("tab"), query.get("recent"))].label
    : path === "/admin/users" ? query.get("tab") === "staff" ? "后台账号" : "站点用户"
    : detail ? "详情" : undefined;
  return <nav aria-label="当前位置" className="admin-crumbs">
    <span>{group?.label ?? "后台"}</span>
    {section && view && <Link href={section.href}>{section.label}</Link>}
    <strong aria-current="page">{view ?? section?.label ?? (path === "/admin/account" ? "修改密码" : "概览")}</strong>
  </nav>;
}

export function AccountMenu({ children }: { children: ReactNode }) {
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      if (menu.current?.open && event.target instanceof Node && !menu.current.contains(event.target)) {
        menu.current.open = false;
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, []);
  return <details ref={menu} className="admin-account-menu"
    onBlur={event => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
    }}
    onKeyDown={event => {
      if (event.key === "Escape") {
        event.currentTarget.open = false;
        event.currentTarget.querySelector("summary")?.focus();
      }
    }}>
    <summary className="admin-topbar-link">账号<span className="admin-menu-chevron" aria-hidden="true" /></summary>
    <div className="admin-account-panel" onClick={event => {
      if ((event.target as Element).closest("a") && menu.current) menu.current.open = false;
    }}>{children}</div>
  </details>;
}

export function AdminNavigation({ isAdmin, brand, badges }: {
  isAdmin: boolean; brand: ReactNode; badges: Record<string, ReactNode>;
}) {
  const path = usePathname();
  const toggle = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const matches = (href: string) => path === href || (href !== "/admin" && path.startsWith(href + "/"));
  const close = () => setExpanded(false);
  return (
    <div className="admin-sidebar" onKeyDown={event => {
      if (expanded && event.key === "Escape") { close(); toggle.current?.focus(); }
    }}>
      <div className="admin-sidebar-brand">{brand}</div>
      <button ref={toggle} type="button" className="admin-menu-toggle" aria-expanded={expanded} aria-controls="admin-menu"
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
                <Link href={link.href} aria-current={matches(link.href) ? "page" : undefined} onNavigate={close}>{link.label}{badges[link.href]}</Link>
              </li>)}
            </ul>
          </details>;
        })}
      </nav>
    </div>
  );
}
