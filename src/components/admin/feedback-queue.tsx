"use client";
import Link from "next/link";
import { feedbackKinds, feedbackPath, feedbackQueueStatuses, kindLabels } from "@/lib/admin-feedback";
import { useQuery } from "@tanstack/react-query";
import type { feedbackPage } from "@/server/admin/feedback-queue";
import { AdminEmpty, AdminPageHead } from "./chrome";
import { AdminSubNav } from "./primitives";
import { FeedbackStatus, states } from "./feedback-status";
import { adminApi } from "./api";

const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Shanghai" });

type Page = Awaited<ReturnType<typeof feedbackPage>>;
export function FeedbackQueue({ initial }: { initial: Page }) {
  const { search } = initial;
  const result = useQuery({ queryKey: ["feedback-queue", search], initialData: initial, staleTime: 30_000, refetchOnWindowFocus: "always", retry: false,
    queryFn: ({ signal }) => adminApi<Page>("GET", "/admin/api/feedback?" + search, undefined, false, signal) });
  const page = result.data;
  const { status, contributor, kind } = page;
  return <>
    {page.contributorHref && <p className="admin-meta"><Link className="admin-link" href={page.contributorHref}>返回用户详情</Link></p>}
    <AdminPageHead title={contributor ? "该用户已采纳的贡献" : "社区反馈"}
      subtitle={contributor ? undefined : "核对插件投稿、资料问题与站点求助，并填写提交人可见的处理结果。"} />
    {!contributor && <AdminSubNav label="按处理状态筛选" items={feedbackQueueStatuses.map(value => ({
      label: states[value], current: value === status, href: feedbackPath({ status: value, kind }),
    }))} />}
    <AdminSubNav compact label="按反馈来源筛选" items={[undefined, ...feedbackKinds].map(value => ({
      label: value ? kindLabels[value] : "全部来源", current: kind === value,
      href: feedbackPath({ status, kind: value, contributor }),
    }))} />
    {result.isError && <p role="alert">读取队列失败。<button onClick={() => result.refetch()}>重试</button></p>}
    {!page.items.length ? <div className="admin-mt"><AdminEmpty title="暂无反馈">当前状态下没有反馈。</AdminEmpty></div>
      : <div className="admin-table-wrap admin-feedback-wrap admin-mt">
        <table className="admin-table admin-feedback-table">
          <thead><tr><th>来源</th><th>主题</th><th>提交人</th><th>状态</th><th>提交时间</th></tr></thead>
          <tbody>{page.items.map(row => <tr key={row.id}>
            <td>{row.sourceLabel}</td>
            <td><Link prefetch={false} className="admin-link admin-row-link" href={"/admin/feedback/" + row.id + "?return=" + encodeURIComponent(page.returnPath)}>
              {row.subject}
            </Link></td>
            <td>{row.name}</td>
            <td><FeedbackStatus accepted={row.accepted} status={status} /></td>
            <td><time dateTime={row.createdAt}>{date.format(new Date(row.createdAt))}</time></td>
          </tr>)}</tbody>
        </table>
      </div>}
    {page.nextCursor && <p className="admin-mt"><Link className="admin-link"
      href={feedbackPath({ status, kind, contributor, cursor: page.nextCursor })}>下一页</Link></p>}
  </>;
}
