import { AdminEmpty, AdminPageHead } from "@/components/admin/chrome";
import { ReleaseHistory } from "@/components/admin/release-history";
import { ReleaseExportForm } from "@/components/admin/release-export";
import { adminPageIdentity } from "@/server/admin/page";
import { catalogMode, runtimeCatalogEnabled } from "@/server/catalog/config";
import { listReleaseHistory, releaseState, readyRevisions } from "@/server/catalog/store";

export const dynamic = "force-dynamic";

export default async function ReleasesPage({ searchParams }: { searchParams: Promise<{ plugin?: string | string[] }> }) {
  const identity = await adminPageIdentity();
  if (!identity) return null;
  if (catalogMode() !== "db") return <AdminEmpty title="需要数据库编辑模式">启用 CATALOG_EDIT_MODE=db 后可导出审阅包。</AdminEmpty>;
  const [releases, ready, baseline] = await Promise.all([
    listReleaseHistory(), readyRevisions(), releaseState(),
  ]);
  const runtime = runtimeCatalogEnabled();
  const { plugin } = await searchParams;
  const selectedPluginId = typeof plugin === "string" && /^[a-z0-9][a-z0-9-]{0,119}$/.test(plugin) ? plugin : undefined;
  return (
    <>
      <AdminPageHead title="目录发布" subtitle={runtime ? "选择要上线的草稿，核对范围后发布" : "导出冻结审阅包，由本机 CLI 构建并切换 3224"} />
      {!runtime && <div className="admin-note admin-mb">导出会冻结选中的草稿。构建失败时保留当前公开版本，并解冻草稿。</div>}
      {identity.role === "admin" ? (
        <ReleaseExportForm
          key={selectedPluginId ?? "all"}
          baselineReleaseId={baseline?.activeReleaseId ?? null}
          selectedPluginId={selectedPluginId}
          ready={ready} runtime={runtime}
        />
      ) : (
        <AdminEmpty title="需要管理员发布">编辑可将草稿加入发布列表，由管理员确认上线。</AdminEmpty>
      )}
      <ReleaseHistory initial={releases}>
        {runtime && identity.role === "admin" && <p className="admin-meta">回退到上一版可运行 <code>npm run catalog:release -- rollback --as {identity.username} --reason &quot;回退原因&quot;</code>。</p>}
      </ReleaseHistory>
    </>
  );
}
