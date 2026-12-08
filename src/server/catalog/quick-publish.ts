import type { AdminIdentity } from "../admin/auth";
import { AdminError } from "../admin/http";
import { runtimeCatalogEnabled } from "./config";
import { requireBaseline } from "./http";
import { exportRelease, type QuickPluginAction } from "./releases";
import { baselineEditorial } from "./store";

export async function quickPublish(action: QuickPluginAction, actor: AdminIdentity, key: string | null) {
  if (!runtimeCatalogEnabled()) throw new AdminError(409, "QUICK_PUBLISH_UNAVAILABLE");
  const { release, pkg } = await requireBaseline();
  if (action.action === "feature") {
    const entry = baselineEditorial(pkg).find(entry => entry.id === action.pluginIds[0]);
    if (entry?.publicationStatus !== "published") throw new AdminError(409, "NOT_RELEASED");
    if (Boolean(entry.featured) === action.featured) return { releaseId: release.id };
  }
  const note = action.action === "introduction" ? "更新插件介绍" :
    action.action === "unpublish" ? "从插件列表下架" : action.featured ? "从插件列表设为精选" : "从插件列表取消精选";
  const result = await exportRelease({
    baselineReleaseId: action.action === "introduction" ? action.baselineReleaseId : release.id,
    pluginRevisions: [], groupRevisions: [], note,
  }, actor, key, action);
  return { releaseId: result.releaseId, ...(action.action === "introduction" ? { draft: result.introDraft ?? null } : {}) };
}
