"use client";

import { HydrationBoundary, useInfiniteQuery, type DehydratedState } from "@tanstack/react-query";
import Link from "next/link";
import { useRef } from "react";
import { candidatePageKey, type CandidateCardPage } from "@/lib/candidate-pages";
import { directoryPageSize } from "@/lib/directory";
import { listPath } from "@/lib/admin-list-path";
import { Button } from "../ui/button";
import { adminApi, errorText } from "./api";
import { BulkCandidateActions } from "./bulk-candidate-actions";
import { CandidateCards } from "./candidate-cards";
import { AdminEmpty } from "./chrome";

type Filters = { q: string; status: string; cursor: string };
const path = "/admin/candidates";

export function DatabaseCandidateList({ state, ...filters }: Filters & { state: DehydratedState }) {
  return <HydrationBoundary state={state}>
    <CandidateList key={listPath(path, filters)} {...filters} />
  </HydrationBoundary>;
}

function CandidateList({ q, status, cursor }: Filters) {
  const grid = useRef<HTMLDivElement>(null);
  const query = useInfiniteQuery({
    queryKey: candidatePageKey(q, status, cursor),
    initialPageParam: cursor || null,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ view: "cards", limit: String(directoryPageSize) });
      if (q) params.set("q", q);
      if (status !== "all") params.set("status", status);
      if (pageParam) params.set("cursor", pageParam);
      return adminApi<CandidateCardPage>("GET", "/admin/api/candidates?" + params, undefined, false, signal);
    },
    getNextPageParam: page => page.nextCursor,
    // SSR supplies the current snapshot on navigation and after review mutations.
    staleTime: Infinity,
    // A long review can outlast the default five-minute inactive cache.
    gcTime: 60 * 60_000,
    retry: false,
  });
  const pages = query.data?.pages ?? [];
  const rows = [...new Map(pages.flatMap(page => page.items.map(row => [row.candidateId, row] as const))).values()];
  const returnPath = listPath(path, { q, status, cursor, page: pages.length });

  async function loadMore() {
    const previousCount = rows.length;
    const result = await query.fetchNextPage({ cancelRefetch: false });
    if (!grid.current || !result.isSuccess) return;
    const url = listPath(path, { q, status, cursor, page: result.data.pages.length });
    window.history.replaceState(null, "", url);
    requestAnimationFrame(() => grid.current?.querySelector(".admin-catalog-grid")?.children.item(previousCount)
      ?.querySelector<HTMLElement>("a[href], summary")?.focus({ preventScroll: true }));
  }

  if (!rows.length) return <AdminEmpty title="没有匹配的候选">调整关键词或状态后重试。</AdminEmpty>;
  return <BulkCandidateActions rows={rows.map(row => ({
    candidateId: row.candidateId, version: row.version, canReject: row.reviewStatus === "pending" || row.reviewStatus === "needs-info",
  }))}>
    <div ref={grid} id="admin-candidate-grid" aria-busy={query.isFetchingNextPage}>
      <CandidateCards rows={rows} linkDetails returnPath={returnPath} />
      {cursor && <Link className="admin-link" href={listPath(path, { q, status })}>从头浏览</Link>}
    </div>
    <div className="directory-load-more">
      <p role="status">已显示 {rows.length} 个候选</p>
      {query.isFetchNextPageError && <p className="admin-bad" role="alert">{errorText(query.error)}</p>}
      {query.hasNextPage && <Button variant="outline" disabled={query.isFetching} waiting={query.isFetchingNextPage}
        aria-controls="admin-candidate-grid" onClick={loadMore}>{query.isFetchNextPageError ? "重试加载" : "加载更多"}</Button>}
    </div>
  </BulkCandidateActions>;
}
