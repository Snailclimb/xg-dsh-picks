"use client";

import Link from "next/link";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { moderationPage, QueueMode, reportDetails } from "@/server/admin/moderation-queue";
import { reportReasons, reportResults } from "@/lib/feedback";
import { beijingDate } from "@/lib/metrics";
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
  return <><ul>{query.data?.pages.flatMap(page => page.items).map((r, i) => <li key={i}>
    {reportReasons[r.reason]} · {r.result ? reportResults[r.result] : "待处理"} · <time dateTime={r.createdAt}>{beijingDate(r.createdAt)}</time>
  </li>)}</ul>{(query.hasNextPage || query.isError) && <Button variant="link" disabled={query.isFetching}
    onClick={() => query.isError && !query.isFetchNextPageError ? query.refetch() : query.fetchNextPage()}>{query.isError ? "重试" : "更多举报原因"}</Button>}</>;
}
export function ModerationQueue({ mode, initial }: { mode: QueueMode; initial: Page }) {
  const query = useInfiniteQuery({
    queryKey: ["moderation", "queue", mode], initialPageParam: null as string | null,
    initialData: { pages: [initial], pageParams: [null] }, staleTime: 15_000, retry: false,
    queryFn: ({ pageParam, signal }) => read<Page>(mode, pageParam, signal),
    getNextPageParam: page => page.nextCursor,
  });
  const items = [...new Map(query.data.pages.flatMap(page => page.items).map(row => [row.id, row])).values()];
  return <>{!items.length && <AdminEmpty title={mode === "comments" ? "暂无待审核评论" : "暂无举报"}>当前列表为空。</AdminEmpty>}
    {items.map(row => <section key={row.id} className="admin-card admin-mt">
      <h2 className="admin-card-title">{row.pluginName}</h2><time dateTime={row.createdAt}>{beijingDate(row.createdAt)}</time>
      {mode !== "comments" && row.href && <Link href={row.href} className="admin-link">打开公开讨论</Link>}
      <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{row.body ?? "评论内容已删除"}</p>
      {row.termLabels.length > 0 && <p className="admin-meta">词库提示 · {row.termLabels.join("、")}</p>}
      {mode === "comments" ? <PendingReviewActions key={row.revision} id={row.id} revision={row.revision} />
        : <><Reasons row={row} mode={mode} />{row.status !== "deleted" && (row.pending || row.status === "hidden") &&
          <ReportReview key={row.groupVersion} id={row.id} groupVersion={row.groupVersion!} hidden={row.status === "hidden"}
            pending={row.pending} canHide={row.status === "visible" || row.status === "hidden"} />}</>}
    </section>)}
    {(query.hasNextPage || query.isError) && <Button disabled={query.isFetching} onClick={() =>
      query.isError && !query.isFetchNextPageError ? query.refetch() : query.fetchNextPage()}>{query.isError ? "重试" : "加载更多"}</Button>}
  </>;
}
