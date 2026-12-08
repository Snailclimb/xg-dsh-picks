"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { detailHref, listPath } from "@/server/admin/nav";
import type { listSiteUsers } from "@/server/admin/site-users";
import type { listStaff } from "@/server/admin/staff-admin";
import { AdminApiError, adminApi } from "./api";
import { AdminEmpty } from "./chrome";
import { SiteUserId } from "./site-user-id";
import { CreateStaffForm } from "./users";

type Page = Awaited<ReturnType<typeof listSiteUsers | typeof listStaff>>;
type Filters = { tab: "site" | "staff"; q: string; status: string; method: string; cursor: string };
const labels = { active: "正常", suspended: "已停用", pending_setup: "待设置密码", disabled: "已停用" };
const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "medium", timeZone: "Asia/Shanghai", hour12: false });

function SiteUserTable({ items, returnPath }: {
  items: Awaited<ReturnType<typeof listSiteUsers>>["items"];
  returnPath: string;
}) {
  return (
    <div className="admin-table-wrap admin-site-users">
      <table className="admin-table" role="table" aria-label="站点用户">
        <thead role="rowgroup"><tr role="row">
          {["用户", "登录方式", "状态", "注册时间", "操作"].map(label =>
            <th key={label} role="columnheader" scope="col">{label}</th>)}
        </tr></thead>
        <tbody role="rowgroup">{items.map(item => {
          const href = detailHref("/admin/users/site", item.id, returnPath);
          const methods = [item.loginMethods.github && "GitHub", item.loginMethods.wechat && "公众号"].filter(method => method !== false);
          const statusClass = item.status === "active" ? "admin-status-published" : "admin-user-suspended";
          const descriptionId = `site-user-id-${item.id}`;
          return (
            <tr key={item.id} role="row">
              <td role="cell" className="admin-user-identity">
                <Link className="admin-link" href={href} aria-describedby={descriptionId}>{item.name}</Link>
                <SiteUserId id={item.id} short descriptionId={descriptionId} />
              </td>
              <td role="cell" className="admin-user-methods">
                {methods.length ? methods.map(method => <span key={method} className="admin-status">{method}</span>)
                  : <span className="admin-meta">无登录方式</span>}
              </td>
              <td role="cell" className="admin-user-status"><span className={`admin-status ${statusClass}`}>{labels[item.status]}</span></td>
              <td role="cell" className="admin-user-time">
                <span className="admin-user-time-label admin-meta">注册于 </span>
                <time dateTime={item.createdAt}>{date.format(new Date(item.createdAt))}</time>
              </td>
              <td role="cell" className="admin-table-action admin-user-action">
                <Link className="admin-link" href={href} aria-label={`查看详情 · ${item.name} · ${item.id.slice(0, 8)}`}>查看详情</Link>
              </td>
            </tr>
          );
        })}</tbody>
      </table>
    </div>
  );
}

export function UserList({ initial, filters }: { initial?: Page; filters: Filters }) {
  const { tab, q, status, method, cursor } = filters;
  const endpoint = listPath(tab === "site" ? "/admin/api/site-users" : "/admin/api/staff", { q, status, method, cursor });
  const query = useQuery({
    queryKey: ["admin-users", tab, endpoint], initialData: initial, staleTime: 30_000,
    refetchOnWindowFocus: "always", retry: false,
    queryFn: async ({ signal }) => {
      try {
        return await adminApi<Page>("GET", endpoint, undefined, false, signal);
      } catch (error) {
        if (error instanceof AdminApiError && [401, 403].includes(error.status)) return null;
        throw error;
      }
    },
  });
  if (query.data === null) {
    return <AdminEmpty title="无法读取账号列表">请使用管理员账号重新登录后台。</AdminEmpty>;
  }

  const page = query.data;
  const returnPath = listPath("/admin/users", filters);
  return <>
    {tab === "staff" && <div className="admin-mb"><CreateStaffForm /></div>}
    {query.isError && <p role="alert">账号数据暂不可读。<button type="button" onClick={() => query.refetch()}>重试</button></p>}
    {query.isPending && <p role="status">正在读取账号列表…</p>}
    {page && <>
      {page.items.length === 0 ? <AdminEmpty title="没有匹配的账号">调整关键词或筛选条件后重试。</AdminEmpty> : tab === "site" ? (
        <SiteUserTable items={page.items.filter(item => "loginMethods" in item)} returnPath={returnPath} />
      ) : (
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead><tr>{["用户名", "显示名", "角色", "状态", "最近登录", "创建时间"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
            <tbody>{page.items.filter(item => "username" in item).map(item => {
              const href = detailHref("/admin/users/staff", item.id, returnPath);
              return <tr key={item.id}>
                <td><Link className="admin-link" href={href}>{item.username}</Link></td>
                <td>{item.name}</td>
                <td>{item.role === "admin" ? "管理员" : "编辑"}</td>
                <td className={item.status === "active" ? "admin-ok" : item.status === "pending_setup" ? "admin-warn" : "admin-bad"}>{labels[item.status]}</td>
                <td>{item.lastLoginAt ? date.format(new Date(item.lastLoginAt)) : "—"}</td>
                <td>{date.format(new Date(item.createdAt))}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
      )}
      <div className="admin-pagination">
        <span>本页 {page.items.length} 条，共 {page.total} 条</span>
        <span>
          {cursor && <Link className="admin-link" href={listPath("/admin/users", { ...filters, cursor: null })}>回到第一页</Link>}
          {page.nextCursor && <Link className="admin-link" href={listPath("/admin/users", { ...filters, cursor: page.nextCursor })}>下一页</Link>}
        </span>
      </div>
    </>}
  </>;
}
