import { directoryGroups } from "../../../scripts/data/schema";
import { AdminError } from "../admin/http";

const automagikDocs = "https://github.com/automagik-si/automagik/blob/609a7f1835a83ee8cf848b7df174b292eca21c90/";
const automagikRemaining = new Map([
  ["automagik-si-bots-dsh", automagikDocs + "apps/bots-dsh/README.md"],
  ["automagik-si-welcome-dsh", automagikDocs + "apps/welcome-dsh/README.md"],
  ["automagik-si-locale-pt-br-dsh", automagikDocs + "apps/locale-pt-br-dsh/README.md"],
]);

type Group = ReturnType<typeof directoryGroups.parse>[number];
export type GroupRemovalEdit = Group | { id: string; deleted: true };

export function groupEditsForQuickUnpublish(rawGroups: unknown, plugins: string | readonly string[]) {
  const removed = new Set(typeof plugins === "string" ? [plugins] : plugins);
  return directoryGroups.parse(rawGroups).flatMap<GroupRemovalEdit>(group => {
    const ids = [group.parentPluginId, ...group.memberIds, ...(group.standaloneIds ?? [])].filter((id): id is string => Boolean(id));
    if (!ids.some(id => removed.has(id))) return [];
    if (ids.every(id => removed.has(id))) return [{ id: group.id, deleted: true as const }];
    const memberIds = group.memberIds.filter(id => !removed.has(id));
    const standaloneIds = group.standaloneIds?.filter(id => !removed.has(id));
    const verifiedAutomagik = !group.publicationMode && group.id === "automagik" && removed.has("automagik-si-acp-dsh") &&
      group.sources.includes(automagikDocs + "README.md") && memberIds.every(id => automagikRemaining.has(id));
    if ((group.parentPluginId && removed.has(group.parentPluginId)) || (!group.publicationMode && !verifiedAutomagik)) {
      throw new AdminError(422, "VALIDATION_FAILED", undefined, [{
        path: "group." + group.id,
        message: `「${group.name}」需要保留有效的收录关系。请一并选择整组插件，或先调整分组。`,
      }]);
    }
    if (new Set(ids.filter(id => !removed.has(id))).size < 2) return [{ id: group.id, deleted: true as const }];
    return [{
      ...group, memberIds, ...(standaloneIds ? { standaloneIds } : {}),
      ...(verifiedAutomagik ? {
        publicationMode: "independent" as const,
        installationEvidence: "Bots 有独立打包安装入口，Welcome 和巴西葡萄牙语包可以分别在 DSH 插件市场安装。证据已固定到作者提交。",
        sources: [...new Set([...group.sources, ...memberIds.map(id => automagikRemaining.get(id)!)])],
      } : {}),
    }];
  });
}
