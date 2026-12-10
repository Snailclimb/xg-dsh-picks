"use client";

import { useState } from "react";
import { AdminBadge } from "./primitives";
import Link from "next/link";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { moderationPage, QueueMode, reportDetails } from "@/server/admin/moderation-queue";
import { reportReasons, reportResults } from "@/lib/feedback";
import { beijingDateTime } from "@/lib/metrics";
import { Button } from "../ui/button";
import { adminApi } from "./api";
import { AdminEmpty } from "./chrome";
import { PendingReviewActions, ReportReview } from "./contribution-review";

type Page = Awaited<ReturnType<typeof moderationPage>>;
function read<T>(mode: QueueMode, cursor: string | null, signal: AbortSignal, comment?: string) {
  const params = new URLSearchParams({ mode });
  if (cursor) params.set("cursor", cursor);
  if (comment) params.set("comment", comment);
  return adminApi<T>("GET", "/admin/api/reports?" + params, undefined, false, signal);
}
function Reasons({ row, mode }: { row: Page["items"][number]; mode: QueueMode }) {
  const query = useInfiniteQuery({
    queryKey: ["moderation", "reasons", mode, row.id, row.groupVersion], initialPageParam: null as string | null, retry: false,
    initialData: { pages: [row.reasons], pageParams: [null] }, staleTime: Infinity,
    queryFn: ({ pageParam, signal }) => read<Awaited<ReturnType<typeof reportDetails>>>(mode, pageParam, signal, row.id),
    getNextPageParam: page => page.nextCursor,
  });
  const [expanded, setExpanded] = useState(false);
  const receipts = query.data.pages.flatMap(page => page.items);
  return <div className="admin-receipts">
    <h3>举报回执</h3>
    <ul>{(expanded ? receipts : receipts.slice(0, 3)).map((r, i) => <li key={i}>
      <strong>{reportReasons[r.reason]}</strong>
      <AdminBadge tone={r.result ? "neutral" : "warning"}>{r.result ? reportResults[r.result] : "待处理"}</AdminBadge>
      <time dateTime={r.createdAt}>{beijingDateTime(r.createdAt)}</time>
    </li>)}</ul>
    {receipts.length > 3 && <Button variant="link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? "收起回执" : "展开其余回执"}
    </Button>}
    {expanded && (query.hasNextPage || query.isError) && <Button variant="link" disabled={query.isFetching}
      onClick={() => query.isError && !query.isFetchNextPageError ? query.refetch() : query.fetchNextPage()}>
      {query.isError ? "重试" : "更多举报原因"}
    </Button>}
  </div>;
}

const labels = { visible: "公开中", hidden: "已隐藏", deleted: "已删除", pending: "待审核", rejected: "已拒绝" };

export function ModerationQueue({ mode, initial }: { mode: QueueMode; initial: Page }) {
  const query = useInfiniteQuery({
    queryKey: ["moderation", "queue", mode], initialPageParam: null as string | null,
    initialData: { pages: [initial], pageParams: [null] }, staleTime: 15_000, retry: false,
    queryFn: ({ pageParam, signal }) => read<Page>(mode, pageParam, signal),
    getNextPageParam: page => page.nextCursor,
  });
  const items = [...new Map(query.data.pages.flatMap(page => page.items).map(row => [row.id, row])).values()];
  return <>{!items.length && <AdminEmpty title={mode === "comments" ? "暂无待审核评论" : "暂无举报"}>当前列表为空。</AdminEmpty>}
    {items.map(row => {
      const comment = mode === "comments";
      const hidden = row.status === "hidden";
      const actionable = !comment && row.status !== "deleted" && (row.pending || hidden);
      return <section key={row.id} tabIndex={-1} data-risk={row.termLabels.length > 0}
        className={"admin-card admin-review admin-mt" + (actionable ? " admin-triage" : "")}>
        <div className="admin-evidence">
          <div className="admin-review-head">
            <h2 className="admin-card-title">{row.pluginName}</h2>
            {!comment && <AdminBadge dot tone={row.status === "visible" ? "success" : hidden ? "danger" : "neutral"}>
              {labels[row.status]}
            </AdminBadge>}
            {row.termLabels.map(label => <AdminBadge key={label} tone="warning">词库提示　{label}</AdminBadge>)}
            <time className="admin-meta" dateTime={row.createdAt}>{beijingDateTime(row.createdAt)}</time>
          </div>
          <blockquote className="admin-quote">{row.body ?? "评论内容已删除"}</blockquote>
          <div className="admin-review-head">
            <span className="admin-meta">作者　{row.authorHref
              ? <Link className="admin-link" href={row.authorHref}>{row.author}</Link> : row.author}</span>
            {!comment && row.href && <Link href={row.href} target="_blank" rel="noopener" className="admin-link">打开公开讨论 ↗</Link>}
            {comment && <PendingReviewActions key={row.revision} id={row.id} revision={row.revision} />}
          </div>
          {!comment && <Reasons key={row.groupVersion} row={row} mode={mode} />}
        </div>
        {actionable && row.groupVersion && <div className="admin-decision">
          <h3 className="admin-card-title">处理举报</h3>
          <ReportReview key={row.groupVersion} id={row.id} groupVersion={row.groupVersion} hidden={hidden}
            pending={row.pending} canHide={row.status === "visible" || hidden} />
        </div>}
      </section>;
    })}
    {(query.hasNextPage || query.isError) && <Button disabled={query.isFetching} onClick={() =>
      query.isError && !query.isFetchNextPageError ? query.refetch() : query.fetchNextPage()}>{query.isError ? "重试" : "加载更多"}</Button>}
  </>;
}
