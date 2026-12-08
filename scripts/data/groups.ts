import { checkPublicationGranularity } from "./publication-granularity";
import { groupPluginIds } from "../../src/lib/directory";
import { directoryGroups, type Editorial } from "./schema";

export function checkDirectoryGroups(input: unknown, published: readonly Editorial[]) {
  const groups = directoryGroups.parse(input);
  const plugins = new Map(published.map((plugin) => [plugin.id, plugin]));
  const groupIds = new Set<string>();
  const usedPlugins = new Set<string>();
  for (const group of groups) {
    if (groupIds.has(group.id) || plugins.has(group.id)) throw new Error("重复目录分组 ID：" + group.id);
    groupIds.add(group.id);
    if (group.kind === "repository" && (group.parentPluginId || group.standaloneIds)) {
      throw new Error("同仓库集合仅包含独立条目：" + group.id);
    }

    const ids = groupPluginIds(group);
    if (ids.length < 2) throw new Error("目录分组至少需要两个插件：" + group.id);
    const repository = plugins.get(ids[0])?.mapping;
    if (!repository) throw new Error("分组引用未发布的插件：" + ids[0]);
    for (const id of ids) {
      const mapping = plugins.get(id)?.mapping;
      if (!mapping) throw new Error("分组引用未发布的插件：" + id);
      if (usedPlugins.has(id)) throw new Error("重复分组成员：" + id);
      usedPlugins.add(id);
      if (mapping.repositoryUrl.toLowerCase() !== repository.repositoryUrl.toLowerCase() ||
          mapping.repoId !== repository.repoId) {
        throw new Error("分组成员必须对应同一仓库：" + id);
      }
    }
    const prefix = repository.repositoryUrl.toLowerCase() + "/blob/";
    if (group.sources.some((source) => !source.toLowerCase().startsWith(prefix))) {
      throw new Error("分组证据必须来自成员所在仓库：" + group.id);
    }
  }

  const repositoryCounts = new Map<number, number>();
  for (const { mapping } of published) {
    if (mapping.repoId) repositoryCounts.set(mapping.repoId, (repositoryCounts.get(mapping.repoId) ?? 0) + 1);
  }
  for (const { id, mapping } of published) {
    if (mapping.repoId && (repositoryCounts.get(mapping.repoId) ?? 0) > 1 && !usedPlugins.has(id)) {
      throw new Error("多插件仓库的条目缺少目录关系：" + id);
    }
  }
  checkPublicationGranularity(groups);
  return groups;
}
