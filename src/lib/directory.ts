import type { DirectoryGroup, DirectoryPlugin } from "../data/catalog-types";
import type { Filters } from "./filters";

export const directoryPageSize = 24;
const publicDirectoryBatchSize = 18;

export function groupPluginIds({ parentPluginId, memberIds, standaloneIds }: DirectoryGroup) {
  return [...(parentPluginId ? [parentPluginId] : []), ...memberIds, ...(standaloneIds ?? [])];
}

export type DirectoryUnit<T extends DirectoryPlugin = DirectoryPlugin> =
  | { type: "plugin"; plugin: T }
  | { type: "group"; group: DirectoryGroup; plugins: T[] };

export function groupDirectory(filters: Filters) {
  return !filters.query && !filters.category && !filters.saved && !filters.featured && filters.sort === "recommended";
}

export function directoryUnits<T extends DirectoryPlugin>(results: readonly T[], groups: readonly DirectoryGroup[]): DirectoryUnit<T>[] {
  if (!groups.length) return results.map(plugin => ({ type: "plugin", plugin }));
  const pluginsById = new Map(results.map((plugin) => [plugin.id, plugin]));
  const groupByPlugin = new Map<string, Extract<DirectoryUnit<T>, { type: "group" }>>();
  for (const group of groups) {
    const plugins = groupPluginIds(group).flatMap((id) => {
      const plugin = pluginsById.get(id);
      return plugin ? [plugin] : [];
    });
    if (plugins.length < 2) continue;
    const unit = { type: "group" as const, group, plugins };
    for (const { id } of plugins) groupByPlugin.set(id, unit);
  }

  const displayed = new Set<string>();
  return results.flatMap((plugin): DirectoryUnit<T>[] => {
    const unit = groupByPlugin.get(plugin.id);
    if (!unit) return [{ type: "plugin", plugin }];
    if (displayed.has(unit.group.id)) return [];
    displayed.add(unit.group.id);
    return [unit];
  });
}

export function readDirectoryPage(search: string) {
  const value = new URLSearchParams(search).get("page");
  if (!value || !/^[1-9]\d*$/.test(value)) return 1;
  const page = Number(value);
  return Number.isSafeInteger(page) ? page : 1;
}

export function writeDirectoryPage(search: string, page: number) {
  const params = new URLSearchParams(search);
  if (Number.isSafeInteger(page) && page > 1) params.set("page", String(page));
  else params.delete("page");
  const serialized = params.toString();
  return serialized ? `?${serialized}` : "";
}

export function loadedDirectory<T extends DirectoryPlugin>(units: readonly DirectoryUnit<T>[], requestedBatches: number) {
  const batchCount = Math.max(1, Math.ceil(units.length / publicDirectoryBatchSize));
  const batches = Number.isSafeInteger(requestedBatches) ? Math.min(batchCount, Math.max(1, requestedBatches)) : 1;
  const visible = units.slice(0, batches * publicDirectoryBatchSize);
  return { batches, visible, hasMore: visible.length < units.length };
}
