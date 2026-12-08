import Link from "next/link";
import { AdminEmpty, AdminPageHead } from "@/components/admin/chrome";
import { CategoryDraftForm } from "@/components/admin/category-draft-form";
import { CategoryDefinitions } from "@/components/admin/category-definitions";
import { resolveCategory } from "@/data/category-ids";
import { categoryRegistry } from "@/data/plugins";
import { readPublicCatalog } from "@/server/catalog/public-runtime";
import { publicPlugins } from "@/data/public-catalog";
import { listPath, detailHref } from "@/server/admin/nav";
import { adminPageIdentity } from "@/server/admin/page";
import { readPlugins } from "@/server/admin/workbench";
import { catalogDbEnabled, runtimeCatalogEnabled } from "@/server/catalog/config";
import { activeBaseline, listPlugins } from "@/server/catalog/store";
import { currentCategoryDraft } from "@/server/catalog/category-drafts";
import { registryFromPackage } from "@/server/catalog/category-validation";

const path = "/admin/categories";
const pageSize = 25;
const uncategorized = { id: "uncategorized", label: "未归类", task: "尚未设置有效分类的条目", redirectTo: null } as const;

function value(item: string | string[] | undefined) {
  return typeof item === "string" ? item : "";
}

const statusLabels = { published: "已发布", draft: "草稿", unpublished: "下架" } as Record<string, string>;
const draftLabels = { editing: "编辑中", ready: "待发布", frozen: "已冻结" } as Record<string, string>;

export default async function CategoriesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const identity = await adminPageIdentity();
  if (!identity) return null;
  const params = await searchParams;
  const db = catalogDbEnabled();
  const [baseline, draft] = db ? await Promise.all([activeBaseline(), currentCategoryDraft()]) : [null, null] as const;
  const published = db ? registryFromPackage(baseline?.pkg) : categoryRegistry;
  const definitions = draft?.definitions ?? published;
  const requestedCategory = value(params.category);
  const category = requestedCategory === "uncategorized" ? requestedCategory
    : definitions.find(item => item.id === requestedCategory && (!item.redirectTo || !published.find(old => old.id === item.id)?.redirectTo))?.id
      ?? resolveCategory(published, requestedCategory)?.id;
  const q = category ? value(params.q).trim().slice(0, 80) : "";
  const cursor = category && /^[a-z0-9-]{1,120}$/.test(value(params.cursor)) ? value(params.cursor) : undefined;
  const requestedPage = Number(value(params.page));
  const database = db ? await listPlugins({ category, q, cursor, limit: pageSize }) : null;
  const files = database ? null : await readPlugins();
  const fileCounts: Record<string, number> = {};
  const matchingFiles = (files?.items ?? []).filter(row => {
    const id = resolveCategory(published, row.category)?.id ?? "uncategorized";
    fileCounts[id] = (fileCounts[id] ?? 0) + 1;
    return id === category && (!q || [row.id, row.name, row.author, row.summary, ...row.tags].some(item => item.toLowerCase().includes(q.toLowerCase())));
  });
  const counts = database?.categoryCounts ?? fileCounts;
  const total = database?.total ?? matchingFiles.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Number.isSafeInteger(requestedPage) ? Math.min(pages, Math.max(1, requestedPage)) : 1;
  const rows = database?.items ?? matchingFiles.slice((page - 1) * pageSize, page * pageSize).map(row => ({
    ...row, draftState: null, draftVersion: 0, baselineMatches: true,
  }));
  const returnPath = listPath(path, { category, q, cursor, page: db ? undefined : page });
  const publishedAliases = new Set(published.filter(item => item.redirectTo).map(item => item.id));
  const visible = definitions.filter(item => !publishedAliases.has(item.id));
  const activeOptions = definitions.filter(item => !item.redirectTo);
  const shownCategories = counts.uncategorized || category === uncategorized.id ? [...visible, uncategorized] : visible;
  const publicCounts: Record<string, number> = {};
  const publishedPlugins = runtimeCatalogEnabled() && baseline ? (await readPublicCatalog()).publicPlugins : publicPlugins;
  for (const plugin of publishedPlugins) publicCounts[plugin.category] = (publicCounts[plugin.category] ?? 0) + 1;
  const selected = shownCategories.find(item => item.id === category);

  return <>
    <AdminPageHead title="分类管理" subtitle="浏览分类与所属插件。调整归类后，随插件草稿发布生效。"
      actions={<Link className="admin-link" href="/admin/plugins">插件管理</Link>} />
    {!db && <p className="admin-note admin-mb">当前为文件模式，可查看分类和所属条目。数据库编辑模式下可以保存分类草稿。</p>}
    {db && identity.role === "admin" && (baseline ? <details className="admin-mb" open={!!draft}>
      <summary className="admin-button-link">编辑分类定义</summary>
      <CategoryDefinitions key={draft ? `${draft.id}:${draft.version}:${draft.state}` : baseline.release.id}
        published={published} definitions={definitions} revision={draft && { id: draft.id, version: draft.version, state: draft.state }} counts={counts} publicCounts={publicCounts} />
    </details> : <p className="admin-note admin-mb">建立目录发布基线后，可编辑分类定义。</p>)}
    <nav className="admin-category-grid" aria-label="插件分类">
      {shownCategories.map(item => <Link key={item.id} className="admin-category-card" href={listPath(path, { category: item.id })}
        aria-current={category === item.id ? "page" : undefined}>
        <strong>{item.label}{item.redirectTo && <span className="admin-meta"> · 待停用</span>}</strong>
        <span className="admin-meta">{item.task}</span>
        <span>{counts[item.id] ?? 0} 个后台条目{item.id !== uncategorized.id && <> · {publicCounts[item.id] ?? 0} 个公开插件</>}</span>
      </Link>)}
    </nav>
    {files?.state === "empty" && <AdminEmpty title="目录资料不可读">无法读取分类条目，请核对当前目录资料。</AdminEmpty>}
    {selected && <section className="admin-mt" aria-labelledby="admin-category-items">
      <h2 className="admin-card-title" id="admin-category-items">{selected.label}的插件</h2>
      <form action={path} method="get" className="admin-filters">
        <input type="hidden" name="category" value={selected.id} />
        <input name="q" defaultValue={q} placeholder="搜索名称、作者或标签" aria-label="在分类内搜索插件" />
        <button type="submit" className="admin-filter-button">搜索</button>
        {q && <Link className="admin-link" href={listPath(path, { category })}>清除搜索</Link>}
      </form>
      {rows.length ? <ul className="admin-card admin-category-items">
        {rows.map(row => <li key={row.id}>
          <div className="admin-category-identity">
            {db ? <Link className="admin-link" href={detailHref("/admin/plugins", row.id, returnPath)}>{row.name || row.id}</Link>
              : <strong>{row.name || row.id}</strong>}
            <div className="admin-meta">{[row.author, statusLabels[row.publicationStatus] ?? row.publicationStatus, row.draftState && draftLabels[row.draftState]].filter(Boolean).join(" · ")}</div>
          </div>
          {db && (row.draftState === "frozen" || !row.baselineMatches
            ? <span className="admin-meta">{row.draftState === "frozen" ? "发布完成后可调整" : "请在编辑页核对旧草稿"}</span>
            : <CategoryDraftForm key={row.draftVersion} id={row.id} name={row.name || row.id}
                category={row.category} version={row.draftVersion} categories={activeOptions} />)}
        </li>)}
      </ul> : <AdminEmpty title="暂无匹配条目">{q ? "可以清除搜索或换一个关键词。" : "该分类暂时没有插件。"}</AdminEmpty>}
      <div className="admin-pagination">
        <span>共 {total} 条，本页 {rows.length} 条</span>
        <span>
          {cursor && <Link className="admin-link" href={listPath(path, { category, q })}>回到第一页</Link>}
          {database?.nextCursor && <Link className="admin-link" href={listPath(path, { category, q, cursor: database.nextCursor })}>下一页</Link>}
          {!db && page > 1 && <Link className="admin-link" href={listPath(path, { category, q, page: page - 1 })}>上一页</Link>}
          {!db && page < pages && <Link className="admin-link" href={listPath(path, { category, q, page: page + 1 })}>下一页</Link>}
        </span>
      </div>
    </section>}
  </>;
}
