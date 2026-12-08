export const recentPluginsStorageKey = "dsh-picks:recent-plugins:v1";
export const recentPluginsLimit = 5;

type RecentStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function recentId(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim().slice(0, 200) || undefined;
  if (!value || typeof value !== "object") return;
  const candidate = "pluginId" in value ? value.pluginId : "id" in value ? value.id : undefined;
  return typeof candidate === "string" ? candidate.trim().slice(0, 200) || undefined : undefined;
}

export function normalizeRecentPluginIds(value: unknown, limit = recentPluginsLimit) {
  if (limit <= 0) return [];
  const candidates = Array.isArray(value)
    ? value
    : value && typeof value === "object" && "ids" in value && Array.isArray(value.ids)
      ? value.ids
      : value && typeof value === "object" && "plugins" in value && Array.isArray(value.plugins)
        ? value.plugins
        : [];
  const ids: string[] = [];
  for (const candidate of candidates) {
    const id = recentId(candidate);
    if (id && !ids.includes(id)) ids.push(id);
    if (ids.length >= limit) break;
  }
  return ids;
}

export function parseRecentPluginIds(value: string | null, limit = recentPluginsLimit) {
  if (!value) return [];
  try {
    return normalizeRecentPluginIds(JSON.parse(value), limit);
  } catch {
    return [];
  }
}

export function readRecentPluginIds(storage: RecentStorage | null | undefined, limit = recentPluginsLimit) {
  try {
    return parseRecentPluginIds(storage?.getItem(recentPluginsStorageKey) ?? null, limit);
  } catch {
    return [];
  }
}

export function writeRecentPluginIds(storage: RecentStorage | null | undefined, ids: readonly string[], limit = recentPluginsLimit) {
  const normalized = normalizeRecentPluginIds(ids, limit);
  try {
    storage?.setItem(recentPluginsStorageKey, JSON.stringify(normalized));
  } catch {
    // Storage can be unavailable in private browsing or when a quota is exceeded.
  }
  return normalized;
}

export function recordRecentPlugin(storage: RecentStorage | null | undefined, id: string, limit = recentPluginsLimit) {
  const normalized = recentId(id);
  const current = readRecentPluginIds(storage, limit);
  return writeRecentPluginIds(storage, normalized ? [normalized, ...current.filter(item => item !== normalized)] : current, limit);
}

export function clearRecentPluginIds(storage: RecentStorage | null | undefined) {
  try {
    storage?.removeItem(recentPluginsStorageKey);
  } catch {
    // Clearing history is best-effort when browser storage is unavailable.
  }
}
