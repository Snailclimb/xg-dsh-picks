import Link from "next/link";
import { AdminEmpty, AdminPageHead } from "@/components/admin/chrome";
import { AdminBadge } from "@/components/admin/primitives";
import { GroupEditor } from "@/components/admin/group-editor";
import { adminPageIdentity } from "@/server/admin/page";
import { detailHref, listPath } from "@/server/admin/nav";
import { catalogMode } from "@/server/catalog/config";
import { selectedBaselineOptions } from "@/server/catalog/baseline-options";
import { listGroups } from "@/server/catalog/store";

export const dynamic = "force-dynamic";

export default async function GroupsPage({ searchParams }: {
  searchParams: Promise<{ q?: string | string[]; cursor?: string | string[] }>;
}) {
  const identity = await adminPageIdentity();
  if (!identity) return null;
  if (catalogMode() !== "db") return <AdminEmpty title="需要数据库编辑模式">启用 CATALOG_EDIT_MODE=db 后可编辑分组。</AdminEmpty>;
  const params = await searchParams;
  const q = (typeof params.q === "string" ? params.q : "").trim().slice(0, 80);
  const cursor = typeof params.cursor === "string" ? params.cursor.slice(0, 120) : "";
  const data = await listGroups({ q, cursor: cursor || null, limit: 25 });
  const plugins = await selectedBaselineOptions(data.items.flatMap(group => [...group.memberIds.slice(0, 4), group.parentPluginId ?? ""]));
  const returnPath = listPath("/admin/groups", { q, cursor: cursor || null });
  const nextHref = data.nextCursor ? listPath("/admin/groups", { q, cursor: data.nextCursor }) : null;
  return (
    <>
      <AdminPageHead title="分组" subtitle="套件与同仓库集合" />
      <div className="admin-note admin-mb">下架成员或缺父级会阻断发布；可在同一批移除分组或修正成员。</div>
      <form className="admin-filters" method="get" action="/admin/groups">
        <input name="q" defaultValue={q} placeholder="搜索分组名称或 ID" aria-label="搜索分组" />
        <button type="submit" className="admin-filter-button">筛选</button>
        {q ? <Link className="admin-meta" href="/admin/groups">清除条件</Link> : null}
      </form>
      <details className="admin-card admin-editor-disclosure admin-mb">
        <summary>新建分组<span>选择插件并说明安装关系</span></summary>
        <GroupEditor isNew groupId="" version={0} initialFields={{ kind: "suite" }} plugins={[]} />
      </details>
      {data.items.length === 0 ? <AdminEmpty title="没有匹配的分组">调整搜索条件，或新建一个分组。</AdminEmpty> : <div className="admin-catalog-grid">
        {data.items.map(group => <article className="admin-catalog-card" key={group.id}>
          <div className="admin-catalog-card-head"><div><h2><Link href={detailHref("/admin/groups", group.id, returnPath)}>{group.name}</Link></h2><p className="admin-meta">{group.publicationMode === "suite" ? "统一安装套件" : group.publicationMode === "independent" ? "分别独立安装" : "收录方式待确认"}</p></div><AdminBadge tone={group.draftState ? "warning" : "success"}>{group.draftState === "ready" ? "待发布" : group.draftState ? "有草稿" : "已发布"}</AdminBadge></div>
          <p className="admin-catalog-summary">{group.reason || "编辑分组，核对插件之间的安装与使用关系。"}</p>
          <div className="admin-catalog-tags">{group.memberIds.slice(0, 4).map(id => <span key={id}>{plugins.find(plugin => plugin.id === id)?.name ?? id}</span>)}{group.memberIds.length > 4 && <span>另 {group.memberIds.length - 4} 项</span>}</div>
          {group.baselineMatches === false && <p className="admin-warn">发布基线已变化，请重新核对。</p>}
          <footer><span className="admin-meta">{group.memberIds.length} 个成员{group.parentPluginId ? ` · 主插件：${plugins.find(plugin => plugin.id === group.parentPluginId)?.name ?? group.parentPluginId}` : ""}</span><Link className="admin-button-link" href={detailHref("/admin/groups", group.id, returnPath)}>编辑分组 →</Link></footer>
        </article>)}
      </div>}
      <div className="admin-pagination"><span>本页 {data.items.length} 条，共 {data.total} 条</span><span>{cursor && <Link className="admin-link" href={listPath("/admin/groups", { q })}>回到第一页</Link>}{nextHref && <Link className="admin-link" href={nextHref}>下一页</Link>}</span></div>
    </>
  );
}
