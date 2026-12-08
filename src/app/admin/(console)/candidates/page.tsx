import { CatalogPresentation } from "@/components/catalog-presentation";
import { generatedIconManifest, generatedAvatars } from "@/data/plugin-icons";
import { categoryRegistry } from "@/data/plugins";
import Link from "next/link";
import { CandidateCards } from "@/components/admin/candidate-cards";
import { DatabaseCandidateList } from "@/components/admin/database-candidate-list";
import { QueryClient, dehydrate } from "@tanstack/react-query";
import { candidatePageKey, toCandidateCardPage, type CandidateCardPage } from "@/lib/candidate-pages";
import { AdminEmpty, AdminPageHead } from "@/components/admin/chrome";
import { CandidateCreateForm } from "@/components/admin/candidate-create";
import { CandidateLoadMore } from "@/components/admin/candidate-load-more";
import { directoryPageSize, readDirectoryPage } from "@/lib/directory";
import { catalogMode } from "@/server/catalog/config";
import { listCandidates } from "@/server/catalog/store";
import type { CandidateStatus } from "@/server/catalog/schema";
import { listPath } from "@/server/admin/nav";
import { readCandidates } from "@/server/admin/workbench";

export const dynamic = "force-dynamic";

function href(page: number, q: string, status: string) {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (status) params.set("status", status);
  if (page > 1) params.set("page", String(page));
  const value = params.toString();
  return "/admin/candidates" + (value ? "?" + value : "");
}

export default async function CandidatesPage({ searchParams }: {
  searchParams: Promise<{ q?: string | string[]; status?: string | string[]; page?: string | string[]; cursor?: string | string[] }>;
}) {
  const params = await searchParams;
  const q = (typeof params.q === "string" ? params.q : "").trim().slice(0, 80);
  const status = ["pending", "approved", "rejected", "needs-info"].includes(String(params.status)) ? String(params.status) : "";
  const cursor = typeof params.cursor === "string" ? params.cursor.slice(0, 300) : "";
  const requested = readDirectoryPage(typeof params.page === "string" ? "?page=" + encodeURIComponent(params.page) : "");
  if (catalogMode() === "db") {
    return <DatabaseCandidates q={q} status={status || (params.status === "all" ? "all" : "pending")} cursor={cursor} batches={requested} />;
  }

  const data = await readCandidates({ includeMetrics: true });
  const needle = q.toLowerCase();
  const filtered = data.items.filter(row =>
    (!status || row.reviewStatus === status) &&
    (!needle || [row.candidateId, row.repository, row.summary, row.pluginId].some(value => value.toLowerCase().includes(needle))));
  const pages = Math.max(1, Math.ceil(filtered.length / directoryPageSize));
  const page = Math.min(requested, pages);
  const rows = filtered.slice(0, page * directoryPageSize);

  return (
    <>
      <AdminPageHead title="候选" />
      <div className="admin-note admin-mb">
        <div className="admin-inline-stats">
          <span>待审 {data.pending}</span>
          <span>批准 {data.decisions.approved}</span>
          <span>需补充 {data.decisions["needs-info"]}</span>
          <span>拒绝 {data.decisions.rejected}</span>
          <span>审核记录 {data.reviews}</span>
        </div>
        <p className="admin-meta">文件模式。启用 CATALOG_EDIT_MODE=db 后可在这里审核并生成草稿。</p>
      </div>
      <form className="admin-filters" method="get" action="/admin/candidates">
        <input name="q" defaultValue={q} placeholder="搜索候选 ID、仓库、摘要或插件 ID" aria-label="搜索候选" />
        <select name="status" defaultValue={status} aria-label="审核状态">
          <option value="">全部状态</option>
          <option value="pending">待审</option>
          <option value="approved">已批准</option>
          <option value="needs-info">需补充</option>
          <option value="rejected">已拒绝</option>
        </select>
        <button type="submit" className="admin-filter-button">筛选</button>
        {q || status ? <Link className="admin-meta" href="/admin/candidates">清除条件</Link> : null}
      </form>
      {data.state === "empty" ? (
        <AdminEmpty title="候选队列为空">{data.note} 采集器生成队列后，这里会显示待审条目。</AdminEmpty>
      ) : filtered.length === 0 ? (
        <AdminEmpty title="没有匹配的候选">调整关键词或状态后重试。</AdminEmpty>
      ) : (
        <CandidateLoadMore key={listPath("/admin/candidates", { q, status })} count={rows.length}
          total={filtered.length} nextHref={page < pages ? href(page + 1, q, status) : null}>
          <CatalogPresentation value={{ registry: categoryRegistry, icons: generatedIconManifest, avatars: generatedAvatars }}>
            <CandidateCards rows={rows} />
          </CatalogPresentation>
        </CandidateLoadMore>
      )}
    </>
  );
}

async function DatabaseCandidates({ q, status, cursor, batches }: { q: string; status: string; cursor: string; batches: number }) {
  const pages: CandidateCardPage[] = [];
  const pageParams: (string | null)[] = [];
  let nextCursor: string | null = cursor || null;
  // Direct links and detail returns restore the requested depth on the server.
  do {
    pageParams.push(nextCursor);
    const page = await listCandidates({ q, status: status === "all" ? null : status as CandidateStatus,
      cursor: nextCursor, limit: directoryPageSize, includeCandidateAvatars: true });
    pages.push(toCandidateCardPage(page));
    nextCursor = page.nextCursor;
  } while (nextCursor && pages.length < batches);
  const client = new QueryClient();
  client.setQueryData(candidatePageKey(q, status, cursor), { pages, pageParams });
  return (
    <>
      <AdminPageHead title="插件审核" />
      <details className="admin-card admin-disclosure admin-mb">
        <summary>录入候选</summary>
        <p className="admin-section-description">填写仓库信息，添加一条待审核的候选。</p>
        <CandidateCreateForm />
      </details>
      <form className="admin-filters" method="get" action="/admin/candidates">
        <input name="q" defaultValue={q} placeholder="搜索候选 ID、仓库、摘要或插件 ID" aria-label="搜索候选" />
        <select name="status" defaultValue={status} aria-label="审核状态">
          <option value="all">全部状态</option>
          <option value="pending">待审</option>
          <option value="approved">已批准</option>
          <option value="needs-info">需补充</option>
          <option value="rejected">已拒绝</option>
        </select>
        <button type="submit" className="admin-filter-button">筛选</button>
        {q || status !== "pending" ? <Link className="admin-meta" href="/admin/candidates">返回待审</Link> : null}
      </form>
      <CatalogPresentation value={{ registry: categoryRegistry, icons: generatedIconManifest, avatars: generatedAvatars }}>
        <DatabaseCandidateList q={q} status={status} cursor={cursor} state={dehydrate(client)} />
      </CatalogPresentation>
    </>
  );
}
