"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type { CardFilter, pluginCardPage } from "@/server/catalog/plugin-card-page";
import { writeDirectoryPage } from "@/lib/directory";
import { DirectoryPluginCard } from "../directory-plugin-card";
import { AdminCatalogIcon } from "./catalog-icon";
import { Button } from "../ui/button";
import { AdminApiError, adminApi } from "./api";
import { BulkPluginActions, PluginSelection } from "./bulk-plugin-actions";
import { PluginCardActions } from "./plugin-card-actions";
import { AdminEmpty } from "./chrome";

type Page = Awaited<ReturnType<typeof pluginCardPage>>;
export function DatabasePluginCards({ filter, initial, requested, canPublish }: {
  filter: CardFilter; initial: {pages: Page[]; pageParams: (string | null)[]}; requested: number; canPublish: boolean;
}) {
  const client = useQueryClient();
  const grid = useRef<HTMLDivElement>(null);
  const query = useInfiniteQuery({
    queryKey: ["plugin-cards", filter], retry: false, staleTime: 60_000, refetchOnWindowFocus: false,
    initialPageParam: null as string | null, initialData: initial,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ view: "cards", ...filter });
      if (pageParam) params.set("cursor", pageParam);
      return adminApi<Page>("GET", "/admin/api/plugins?" + params, undefined, false, signal);
    },
    getNextPageParam: page => page.nextCursor,
  });
  const { pages } = query.data;
  const items = pages.flatMap(page => page.items);
  const count = pages.length;
  const { fetchNextPage, refetch, hasNextPage, isFetching, isError } = query;
  const stale = query.error instanceof AdminApiError && query.error.code === "CURSOR_STALE";
  const recovered = useRef(false);
  const checkedSnapshot = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (checkedSnapshot.current === initial.pages[0].version) return;
    checkedSnapshot.current = initial.pages[0].version;
    if (pages[0].version !== initial.pages[0].version) void refetch();
  }, [initial, pages, refetch]);
  useEffect(() => {
    if (stale && !isFetching && !recovered.current) {
      recovered.current = true;
      void refetch();
    } else if (!isError && !isFetching && hasNextPage && count < requested) void fetchNextPage();
  }, [stale, isFetching, isError, hasNextPage, count, requested, fetchNextPage, refetch]);
  useEffect(() => {
    const key = ["plugin-card-anchor", filter];
    const anchor = client.getQueryData<string>(key);
    if (!anchor) return;
    const link = grid.current?.querySelector<HTMLElement>('[data-edit-id="' + CSS.escape(anchor) + '"]');
    if (!link) return;
    const frame = requestAnimationFrame(() => {
      link.scrollIntoView({ block: "center" });
      link.focus({ preventScroll: true });
      client.removeQueries({ queryKey: key, exact: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [client, filter, count]);
  const params = new URLSearchParams();
  if (filter.q) params.set("q", filter.q);
  params.set("status",filter.status);
  if (filter.sort !== "recommended") params.set("sort",filter.sort);
  if (count > 1) params.set("page",String(count));
  const returnPath = "/admin/plugins?" + params;
  async function more() {
    recovered.current = false;
    if ((isError && !query.isFetchNextPageError) || stale) { await refetch(); return; }
    const result = await fetchNextPage();
    if (result.isError || !result.data) return;
    const search = writeDirectoryPage(window.location.search, result.data.pages.length);
    window.history.replaceState(null, "", window.location.pathname + search + window.location.hash);
    requestAnimationFrame(() => grid.current?.children.item(items.length)?.querySelector<HTMLElement>("a[href]")?.focus({ preventScroll: true }));
  }
  if (!items.length && !isError) return <AdminEmpty title="没有匹配的插件">调整关键词或状态后重试。</AdminEmpty>;
  const content = <>
    <div className="directory-grid" id="admin-plugin-grid" ref={grid}>{items.map(row => {
      const href = "/admin/plugins/" + encodeURIComponent(row.id) + "?return=" + encodeURIComponent(returnPath);
      return <DirectoryPluginCard plainStatus key={row.id} plugin={row.plugin} headingLevel="h2" categoryLabel={row.categoryLabel} freshnessAt={pages[0].at}
        icon={<AdminCatalogIcon id={row.id} category={row.plugin.category} repositoryUrl={row.plugin.repositoryUrl} override={row.icon} avatarSrc={row.avatar} />}
        rating={row.rating} href={row.published ? undefined : href} footerAction={<>
          {canPublish && <PluginSelection id={row.id} name={row.name} />}
          <Button asChild variant="outline"><Link href={href} data-edit-id={row.id} prefetch={false} onNavigate={() => client.setQueryData(["plugin-card-anchor", filter], row.id)} aria-label={"编辑 " + row.name}>编辑</Link></Button>
          {row.status === "unpublished" && <span className="admin-meta">{row.removal ? (row.state === "frozen" ? "下架处理中" : "待下架") : "已下架"}</span>}
          {canPublish && row.status === "published" && (row.state ? <span className="admin-meta">{row.state === "frozen" ? "发布处理中" : "有编辑草稿"}</span>
            : <PluginCardActions id={row.id} name={row.name} featured={row.featured} />)}
        </>} />;
    })}</div>
    <div className="directory-load-more"><p role="status">已显示 {items.length} / {pages[0].total} 个插件</p>
      {(hasNextPage || isError) && <Button variant="outline" disabled={isFetching} onClick={more}>{isError ? "重试" : "加载更多"}</Button>}
    </div>
  </>;
  return canPublish ? <BulkPluginActions rows={items.map(row => ({ id: row.id, canUnpublish: row.status === "published" && !row.state }))}>{content}</BulkPluginActions> : content;
}
