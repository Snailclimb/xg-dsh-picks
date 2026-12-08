import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminEmpty, AdminPageHead } from "@/components/admin/chrome";
import { PluginEditor } from "@/components/admin/plugin-editor";
import { adminPageIdentity } from "@/server/admin/page";
import { catalogMode, runtimeCatalogEnabled } from "@/server/catalog/config";
import { baselineIcon } from "@/server/catalog/icons";
import { activeBaseline, getPlugin } from "@/server/catalog/store";
import { safeAdminListPath } from "@/server/admin/nav";
import { pluginIconKeys } from "@/data/plugin-icons";
import { resolveCategory } from "@/data/category-ids";
import { currentCategoryDraft } from "@/server/catalog/category-drafts";
import { registryFromPackage } from "@/server/catalog/category-validation";

export const dynamic = "force-dynamic";

type Fields = Record<string, unknown>;

function strip(entry: Record<string, unknown> | null) {
  if (!entry) return {};
  const { id: _id, candidateId: _candidateId, publicationStatus: _publicationStatus, verification: _verification, mapping: _mapping, ...fields } = entry;
  return fields as Fields;
}

export default async function PluginEditPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ return?: string | string[] }>;
}) {
  const identity = await adminPageIdentity();
  if (!identity) return null;
  if (catalogMode() !== "db") {
    return <AdminEmpty title="需要数据库编辑模式">启用 CATALOG_EDIT_MODE=db 后可编辑插件草稿。</AdminEmpty>;
  }
  const { id } = await params;
  const query = await searchParams;
  const returnPath = safeAdminListPath(typeof query.return === "string" ? query.return : null, "/admin/plugins");
  const plugin = await getPlugin(id);
  if (!plugin) notFound();
  const [baseline, categoryDraft] = await Promise.all([activeBaseline(), currentCategoryDraft()]);
  const published = registryFromPackage(baseline?.pkg);
  const initialFields = plugin.active ? { ...plugin.active.fields } : strip(plugin.baseline as unknown as Record<string, unknown> | null);
  if (initialFields.category) initialFields.category = resolveCategory(published, initialFields.category)?.id ?? initialFields.category;
  const categories = (categoryDraft?.definitions ?? published)
    .filter(category => !category.redirectTo || category.id === initialFields.category)
    .map(category => category.redirectTo ? { ...category, label: category.label + "（待迁移）" } : category);
  const initialIcon = plugin.active?.icon ?? (baseline ? baselineIcon(baseline.pkg, id, plugin.baseline?.category ?? "interface") : null);
  return (
    <>
      <AdminPageHead
        title={String(initialFields.name ?? id)}
        subtitle={id}
        actions={<span className="admin-inline-stats"><Link className="admin-link" href={returnPath}>返回插件列表</Link><Link className="admin-link" href={"/admin/plugins/" + encodeURIComponent(id) + "/preview?return=" + encodeURIComponent(returnPath)}>预览</Link></span>}
      />
      {plugin.baseline && plugin.active && plugin.active.baselineReleaseId !== plugin.baselineReleaseId ? (
        <div className="admin-note admin-mb">草稿基于旧基线生成，发布前请重新核对字段与来源映射。</div>
      ) : null}
      <PluginEditor
        pluginId={id}
        version={plugin.active?.version ?? 0}
        initialFields={initialFields}
        initialMapping={(plugin.active?.mapping ?? plugin.baseline?.mapping ?? null) as Record<string, unknown> | null}
        initialIcon={initialIcon as never}
        iconKeys={pluginIconKeys}
        categories={categories}
        isAdmin={identity.role === "admin"}
        hasBaseline={!!plugin.baseline}
        initialIntent={plugin.active?.intent ?? "publish"}
        initialState={plugin.active?.state ?? null}
        directIntroduction={identity.role === "admin" && runtimeCatalogEnabled() &&
          plugin.baselineReleaseId && plugin.baseline?.publicationStatus === "published" ? {
            releaseId: plugin.baselineReleaseId,
            summary: plugin.baseline.summary,
            shortDescription: plugin.baseline.shortDescription ?? "",
            introImageUrl: plugin.baseline.introImageUrl ?? "",
          } : undefined}
      />
    </>
  );
}
