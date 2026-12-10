import Link from "next/link";
import { DatabasePluginCards } from "@/components/admin/database-plugin-cards";
import { initialPluginCards, type CardFilter } from "@/server/catalog/plugin-card-page";
import { PluginLoadMore } from "@/components/admin/plugin-load-more";
import { AdminCatalogIcon } from "@/components/admin/catalog-icon";
import { DirectoryPluginCard } from "@/components/directory-plugin-card";
import { publicPlugin } from "@/data/public-catalog";
import { resolveCategory } from "@/data/category-ids";
import { categoryRegistry } from "@/data/plugins";
import { freshnessSnapshot } from "@/lib/metrics";
import { directoryPageSize } from "@/lib/directory";
import { findPlugins, initialFilters, sortOptions, type Sort } from "@/lib/filters";
import { directoryRatings } from "@/server/community/rating-aggregate";
import { publicRepositoryMetrics, withRepositoryMetrics } from "@/server/catalog/public-repository-metrics";
import type { DirectoryPlugin } from "@/data/catalog-types";
import { AdminEmpty, AdminPageHead } from "@/components/admin/chrome";
import { adminPageIdentity } from "@/server/admin/page";
import { catalogMode, runtimeCatalogEnabled } from "@/server/catalog/config";
import { detailHref, listPath } from "@/server/admin/nav";
import { readPlugins } from "@/server/admin/workbench";

export const dynamic = "force-dynamic";

export default async function PluginsPage({ searchParams }: {
  searchParams: Promise<{ q?: string | string[]; status?: string | string[]; sort?: string | string[]; page?: string | string[] }>;
}) {
  const params = await searchParams;
  const q = (typeof params.q === "string" ? params.q : "").trim().slice(0, 80);
  const status = ["published", "draft", "unpublished", "all"].includes(String(params.status)) ? String(params.status) : "published";
  const sort: Sort = sortOptions.find(option => option.id === params.sort)?.id ?? "recommended";
  const depth = typeof params.page === "string" && /^[1-9]\d*$/.test(params.page) ? Number(params.page) : 1;
  const requested = Number.isSafeInteger(depth) ? depth : 1;
  const database = catalogMode() === "db";
  const filter = { q, sort, status };
  const identity = database ? await adminPageIdentity() : null;
  if (database && !identity) return null;
  return <>
    <AdminPageHead title="插件管理" subtitle={database ? "查找插件，编辑资料，并在发布前检查草稿。" : "查找插件，核对资料与发布状态。"} actions={<div className="admin-inline-stats"><Link className="admin-button-link" href="/admin/categories">分类管理</Link>{database && <Link className="admin-link" href="/admin/candidates">审核候选插件</Link>}</div>} />
    {!database && <div className="admin-note admin-mb">文件模式只读。启用 CATALOG_EDIT_MODE=db 后可编辑草稿、图标与发布状态。</div>}
    <form className="admin-filters" method="get" action="/admin/plugins">
      <input name="q" defaultValue={q} placeholder="搜索名称、作者、摘要或标签" aria-label="搜索插件" />
      <select name="status" defaultValue={status} aria-label="发布状态">
        <option value="published">已发布</option><option value="all">全部状态</option><option value="draft">草稿</option><option value="unpublished">下架</option>
      </select>
      <select name="sort" defaultValue={sort} aria-label="排序">{sortOptions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select>
      <button type="submit" className="admin-filter-button">搜索</button>
      {(q || status !== "published" || sort !== "recommended") && <Link className="admin-meta" href="/admin/plugins">清除条件</Link>}
    </form>
    {database ? <DatabasePluginCards key={JSON.stringify(filter)} filter={filter} initial={await initialPluginCards(filter, requested)}
      requested={requested} canPublish={identity?.role === "admin" && runtimeCatalogEnabled()} />
      : <FilePluginCards filter={filter} requested={requested} />}
  </>;
}

async function FilePluginCards({ filter: { q, status, sort }, requested }: { filter: CardFilter; requested: number }) {
  const result = await readPlugins();
  if (result.state === "empty") return <AdminEmpty title="编辑资料不可读">content/plugins/editorial.json 缺失或格式无效。</AdminEmpty>;
  const needle = q.toLowerCase();
  const rows = result.items.filter(row => (status === "all" || row.publicationStatus === status) &&
    (!needle || [row.name, row.author, row.id, row.summary, ...row.tags].some(value => value.toLowerCase().includes(needle))));
  if (!rows.length) return <AdminEmpty title="没有匹配的插件">调整关键词或状态后重试。</AdminEmpty>;
  const [ratings, metrics] = await Promise.all([directoryRatings().catch(() => null), publicRepositoryMetrics()]);
  const freshnessAt = freshnessSnapshot();
  const entries = rows.map(row => {
    const published = row.publicationStatus === "published" ? publicPlugin(row.id) : undefined;
    const plugin: DirectoryPlugin = published ? withRepositoryMetrics(published, metrics) : {
      ...row, repositoryUrl: "", name: row.name || row.id, category: row.category || "interface", tags: [row.tags[0] ?? "", row.tags[1] ?? ""],
      aliases: [], metrics: { github: null, npm: { downloads: null } },
    };
    return { row, plugin, published };
  });
  const sorted = findPlugins(entries.map(entry => ({ ...entry.plugin, id: entry.row.id })), { ...initialFilters, sort }, new Set(), freshnessAt);
  const order = new Map(sorted.map((plugin, i) => [plugin.id, i]));
  const terms = q.normalize("NFKC").toLowerCase().split(/\s+/u).filter(Boolean);
  const hits = (name: string) => terms.filter(term => name.normalize("NFKC").toLowerCase().includes(term)).length;
  entries.sort((a,b) => (sort === "recommended" ? hits(b.plugin.name) - hits(a.plugin.name) : 0) || order.get(a.row.id)! - order.get(b.row.id)!);
  const batches = Math.min(Number.isSafeInteger(requested) ? requested : 1, Math.ceil(rows.length / directoryPageSize));
  const path = listPath("/admin/plugins", { q, status, sort, page: batches });
  return <PluginLoadMore key={path} initialBatches={batches}
    cards={entries.map(({ row, plugin, published }) => <DirectoryPluginCard plainStatus icon={<AdminCatalogIcon id={row.id} category={plugin.category} repositoryUrl={plugin.repositoryUrl} />} key={row.id} plugin={plugin} headingLevel="h2"
      categoryLabel={resolveCategory(categoryRegistry, plugin.category)?.label} freshnessAt={freshnessAt} href={published ? undefined : detailHref("/admin/plugins", row.id, path)}
      rating={ratings ? ratings[row.id] ?? { average: null, count: 0 } : "unavailable"} />)} />;
}
