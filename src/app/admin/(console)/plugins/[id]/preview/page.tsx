import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminEmpty, AdminPageHead } from "@/components/admin/chrome";
import { AdminIcon, AdminInstallCommand } from "@/components/admin/admin-icon";
import type { PluginIconKey } from "@/data/plugin-icons";
import { PluginMetrics, PluginSource } from "@/components/plugin-metrics";
import { PluginIntroduction } from "@/components/plugin-introduction";
import { PluginCardIdentity, PluginDetailIntro } from "@/components/plugin-summary";
import { adminPageIdentity } from "@/server/admin/page";
import { catalogMode } from "@/server/catalog/config";
import { buildPluginPreview } from "@/server/catalog/preview";
import { safeAdminListPath } from "@/server/admin/nav";

export const dynamic = "force-dynamic";
const renderedAt = Date.now();

export default async function PluginPreviewPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ return?: string | string[] }>;
}) {
  const identity = await adminPageIdentity();
  if (!identity) return null;
  if (catalogMode() !== "db") return <AdminEmpty title="需要数据库编辑模式">启用 CATALOG_EDIT_MODE=db 后可预览草稿。</AdminEmpty>;
  const { id } = await params;
  const query = await searchParams;
  const returnPath = safeAdminListPath(typeof query.return === "string" ? query.return : null, "/admin/plugins");
  const preview = await buildPluginPreview(id);
  if (!preview) notFound();
  const plugin = preview.plugin;
  const icon = <AdminIcon iconKey={preview.iconKey as PluginIconKey} logo={preview.logoPreview} />;

  return (
    <>
      <AdminPageHead
        title="受保护预览"
        subtitle={id}
        actions={<span className="admin-inline-stats"><Link className="admin-link" href={"/admin/plugins/" + encodeURIComponent(id) + "?return=" + encodeURIComponent(returnPath)}>返回编辑</Link><Link className="admin-link" href={returnPath}>插件列表</Link></span>}
      />
      {!preview.baselineMatches ? <div className="admin-note admin-mb">当前草稿基于旧基线，发布前请重新核对。</div> : null}
      {preview.blockers.length ? (
        <div className="admin-form-error admin-mb">
          <strong>发布前仍需修正</strong>
          <ul>{preview.blockers.map((blocker) => <li key={blocker.path}>{blocker.path}：{blocker.message}</li>)}</ul>
        </div>
      ) : null}

      <section className="admin-card">
        <h2 className="admin-card-title">目录卡片</h2>
        <article className="directory-row admin-preview-card" data-plugin={plugin.id} data-category={plugin.category}>
          <PluginCardIdentity plugin={plugin} categoryLabel={preview.categoryLabel} icon={icon} />
        </article>
      </section>

      <section className="admin-card admin-mt">
        <h2 className="admin-card-title">详情介绍</h2>
        <PluginDetailIntro plugin={plugin} categoryLabel={preview.categoryLabel} icon={<AdminIcon iconKey={preview.iconKey as PluginIconKey} logo={preview.logoPreview} size="title" />} listed showCategoryIcon={false} />
        <PluginIntroduction plugin={plugin} />
        <section className="panel">
          <h2 className="section-title">安装与使用</h2>
          <dl className="detail-list">
            <div><dt>前置条件</dt><dd>{plugin.requirements}</dd></div>
            <div><dt>已知限制</dt><dd>{plugin.limitations}</dd></div>
            <div><dt>平台与入口</dt><dd>{plugin.platforms}</dd></div>
            <div><dt>服务与费用</dt><dd>{plugin.cost}</dd></div>
          </dl>
          {plugin.install ? <AdminInstallCommand install={plugin.install} /> : null}
        </section>
        <section className="panel">
          <h2 className="section-title">来源与指标</h2>
          <PluginMetrics metrics={plugin.metrics} freshnessAt={renderedAt} />
          <PluginSource plugin={plugin} showRepository />
        </section>
      </section>

      <section className="admin-card admin-mt">
        <h2 className="admin-card-title">字段差异</h2>
        {preview.diff.length === 0 ? <p className="admin-meta">与当前发布基线一致。</p> : (
          <div className="admin-table-wrap">
            <table className="admin-table admin-diff">
              <thead><tr><th>字段</th><th>基线</th><th>草稿</th></tr></thead>
              <tbody>
                {preview.diff.map((row) => (
                  <tr key={row.field}>
                    <td><code>{row.field}</code></td>
                    <td><pre>{row.before || "—"}</pre></td>
                    <td><pre>{row.after || "—"}</pre></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
