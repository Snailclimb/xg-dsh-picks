"use client";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import type { feedbackPage } from "@/server/admin/feedback-queue";
import { AdminEmpty, AdminPageHead } from "./chrome";
import { adminApi } from "./api";

const statuses = ["pending", "resolved", "rejected"] as const;
const states = { pending: "待处理", resolved: "已处理", rejected: "已拒绝" };
const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Shanghai" });

type Page = Awaited<ReturnType<typeof feedbackPage>>;
export function FeedbackQueue({ initial, search }: { initial: Page; search: string }) {
  const result = useQuery({ queryKey: ["feedback-queue", search], initialData: initial, staleTime: 30_000, refetchOnWindowFocus: "always", retry: false,
    queryFn: ({ signal }) => adminApi<Page>("GET", "/admin/api/feedback?" + search, undefined, false, signal) });
  const page = result.data;
  const { status, contributor } = page;
  return <>
    {contributor && <p className="admin-meta"><Link className="admin-link" href={"/admin/users/site/" + contributor}>返回用户详情</Link></p>}
    <AdminPageHead title={contributor ? "该用户已采纳的贡献" : "社区反馈"}
      subtitle={contributor ? undefined : "核对插件投稿、资料问题与站点求助，并填写提交人可见的处理结果。"} />
    {!contributor && <nav className="admin-inline-stats admin-mt admin-feedback-status" aria-label="按处理状态筛选">
      {statuses.map(value => <Link key={value} className="admin-link" aria-current={value === status ? "page" : undefined}
        href={"/admin/feedback?status=" + value}>{states[value]}</Link>)}
    </nav>}
    {result.isError && <p role="alert">读取队列失败。<button onClick={() => result.refetch()}>重试</button></p>}
    {!page.items.length ? <div className="admin-mt"><AdminEmpty title="暂无反馈">当前状态下没有反馈。</AdminEmpty></div>
      : <div className="admin-table-wrap admin-mt">
        <table className="admin-table">
          <thead><tr><th>来源</th><th>插件或仓库</th><th>状态</th><th>提交时间</th></tr></thead>
          <tbody>{page.items.map(row => <tr key={row.id}>
            <td>{row.sourceLabel}</td>
            <td><Link className="admin-link" href={"/admin/feedback/" + row.id + "?return=" + encodeURIComponent("/admin/feedback?" + search)}>
              {row.subject}
            </Link></td>
            <td>{row.accepted ? "已采纳" : states[status]}</td>
            <td><time dateTime={row.createdAt}>{date.format(new Date(row.createdAt))}</time></td>
          </tr>)}</tbody>
        </table>
      </div>}
    {page.nextCursor && <p className="admin-mt"><Link className="admin-link"
      href={"/admin/feedback?" + new URLSearchParams({ status, cursor: page.nextCursor, ...(contributor ? { contributor } : {}) })}>下一页</Link></p>}
  </>;
}
