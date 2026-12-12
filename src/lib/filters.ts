import type { Category, DirectoryPlugin } from "@/data/catalog-types";
import { categoryRegistry } from "@/data/plugins";
import { resolveCategory, type CategoryDefinition } from "@/data/category-ids";

export const sortOptions = [
  { id: "recommended", label: "综合" },
  { id: "newest", label: "最新收录" },
  { id: "stars", label: "Star" },
  { id: "npm", label: "下载" },
] as const;
export type Sort = (typeof sortOptions)[number]["id"];
export type Filters = { query: string; category: Category | ""; saved: boolean; featured: boolean; sort: Sort };
export const initialFilters: Filters = { query: "", category: "", saved: false, featured: false, sort: "recommended" };
export const maxQueryLength = 120;

export function cleanQuery(query: string) {
  return query.slice(0, maxQueryLength).trim().replace(/\s+/gu, " ");
}

export function readFilters(search: string, registry: readonly CategoryDefinition[] = categoryRegistry): Filters {
  const params = new URLSearchParams(search);
  const category = resolveCategory(registry, params.get("category"));
  return {
    query: cleanQuery(params.get("q") ?? ""),
    category: category?.id ?? "",
    saved: params.get("saved") === "1",
    featured: params.get("featured") === "1",
    sort: sortOptions.find(({ id }) => id === params.get("sort"))?.id ?? initialFilters.sort,
  };
}

export function writeFilters(search: string, filters: Filters) {
  const params = new URLSearchParams(search);
  for (const [key, value] of [
    ["q", filters.query],
    ["category", filters.category],
    ["saved", filters.saved ? "1" : ""],
    ["featured", filters.featured ? "1" : ""],
    ["sort", filters.sort === "recommended" ? "" : filters.sort],
  ]) {
    if (value) params.set(key, value);
    else params.delete(key);
  }
  const serialized = params.toString();
  return serialized ? `?${serialized}` : "";
}

function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase();
}

const taskSearches = [
  {
    queries: ["微信", "微信下任务", "微信派任务", "微信发任务", "用微信下任务", "微信里下任务"],
    keywords: [["微信", "wechat"], ["下任务", "发任务", "派任务", "派发任务", "远程管理", "远程控制"]],
    shortQuery: "微信",
  },
  {
    queries: ["微信接入", "接入微信", "连接微信"],
    keywords: [["微信", "wechat"], ["接入", "绑定", "收发消息", "派发任务"]],
    shortQuery: "微信",
  },
  {
    queries: ["手机派任务", "手机下任务", "手机发任务", "用手机派任务", "手机远程控制"],
    keywords: [["手机", "移动端"], ["下任务", "发任务", "派任务", "派发任务", "远程控制", "发送指令", "操控"]],
    shortQuery: "手机",
  },
  {
    queries: ["论文检索", "搜论文", "找论文", "搜索论文", "学术检索", "学术搜索"],
    keywords: [["论文", "文献", "学术"], ["检索", "搜索", "查找", "找论文", "搜论文"]],
    shortQuery: "论文",
  },
];

function taskSearch(query: string) {
  return taskSearches.find(({ queries }) => queries.includes(query));
}

export function shorterSearchQuery(query: string) {
  const compact = normalize(query).replace(/\s+/gu, "");
  const short = taskSearch(compact)?.shortQuery ?? taskSearches.find(({ shortQuery }) => compact.includes(shortQuery))?.shortQuery;
  return short === compact ? undefined : short;
}

function pluginMatcher(filters: Filters, favorites: ReadonlySet<string>, registry: readonly CategoryDefinition[]) {
  const terms = normalize(filters.query).split(/\s+/u).filter(Boolean);
  const task = taskSearch(terms.join(""));
  const repository = terms.length === 1
    ? /^(?:https?:\/\/)?github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?(?:[?#].*)?$/.exec(terms[0])?.[1]
    : undefined;
  const neutral = { nameHits: 0, taskMatch: false };
  return (plugin: DirectoryPlugin) => {
    if (filters.saved && !favorites.has(plugin.id)) return;
    if (filters.featured && !plugin.featured) return;
    if (!terms.length) return neutral;

    const slug = plugin.repositoryUrl.replace(/^https:\/\/github\.com\//i, "").toLowerCase();
    if (repository) return slug === repository ? neutral : undefined;
    const purpose = normalize([plugin.name, plugin.shortDescription, plugin.summary, ...plugin.tags, ...plugin.aliases].join(" "));
    const category = resolveCategory(registry, plugin.category)?.label;
    const searchable = purpose + " " + normalize([plugin.id, plugin.author, slug, category].join(" "));
    const taskMatch = task?.keywords.every(group => group.some(word => purpose.includes(word))) ?? false;
    if (!taskMatch && !terms.every(term => searchable.includes(term))) return;
    if (filters.sort !== "recommended") return neutral;
    const name = normalize(plugin.name);
    return { nameHits: terms.filter(term => name.includes(term)).length, taskMatch };
  };
}

export function pluginSortValue(plugin: DirectoryPlugin, sort: Sort, now: number) {
  if (sort === "recommended") return rankingScore(plugin, now);
  if (sort === "newest") return dateValue(plugin.addedAt);
  return sortMetric(plugin, sort)?.value ?? -1;
}

function rankedPlugins<T extends DirectoryPlugin>(
  plugins: readonly T[], filters: Filters, favorites: ReadonlySet<string>, now: number,
  registry: readonly CategoryDefinition[], counts?: Map<string, number>,
) {
  const match = pluginMatcher(filters, favorites, registry);
  const matches: { plugin: T; nameHits: number; taskMatch: boolean; score: number }[] = [];
  let total = 0;
  for (const plugin of plugins) {
    const inCategory = !filters.category || plugin.category === filters.category;
    if (!inCategory && !counts) continue;
    const relevance = match(plugin);
    if (!relevance) continue;
    // Category chips count all matches, but only the selected category needs ranking.
    if (counts) {
      total++;
      counts.set(plugin.category, (counts.get(plugin.category) ?? 0) + 1);
    }
    if (inCategory) matches.push({ plugin, ...relevance, score: pluginSortValue(plugin, filters.sort, now) });
  }
  counts?.set("", total);

  const metricOrder = filters.sort === "stars" || filters.sort === "npm";
  return matches.sort((a, b) => {
    const difference = b.nameHits - a.nameHits || Number(b.taskMatch) - Number(a.taskMatch) || b.score - a.score;
    if (difference) return difference;
    if (!metricOrder) return a.plugin.id.localeCompare(b.plugin.id);
    return a.plugin.id < b.plugin.id ? -1 : a.plugin.id > b.plugin.id ? 1 : 0;
  }).map(({ plugin }) => plugin);
}

export function findPlugins<T extends DirectoryPlugin>(plugins: readonly T[], filters: Filters, favorites: ReadonlySet<string>, now = Date.now(), registry: readonly CategoryDefinition[] = categoryRegistry) {
  return rankedPlugins(plugins, filters, favorites, now, registry);
}

export function filterDirectory(
  plugins: readonly DirectoryPlugin[], filters: Filters, favorites: ReadonlySet<string>, now: number,
  registry: readonly CategoryDefinition[], taskCounts: ReadonlyMap<string, number>,
) {
  const counts = filters.query || filters.saved || filters.featured ? new Map<string, number>() : undefined;
  const results = rankedPlugins(plugins, filters, favorites, now, registry, counts);
  const query = results.length ? undefined : shorterSearchQuery(filters.query);
  let suggestedQuery: string | undefined;
  if (query) {
    const match = pluginMatcher({ ...filters, query }, favorites, registry);
    if (plugins.some(plugin => (!filters.category || plugin.category === filters.category) && match(plugin))) suggestedQuery = query;
  }
  return { results, categoryCounts: counts ?? taskCounts, suggestedQuery };
}

export function sortMetric(plugin: DirectoryPlugin, sort: Sort) {
  if (sort === "npm") {
    const downloads = plugin.metrics.npm.downloads;
    return downloads ? { label: "npm 下载", value: downloads.count, lastSuccessAt: downloads.lastSuccessAt } : null;
  }
  const github = plugin.metrics.github;
  return github ? { label: "仓库 Star", value: github.stars, lastSuccessAt: github.lastSuccessAt } : null;
}

export const rankingWeights = {
  popularity: 45, activity: 35, freshness: 20,
  starLogCeiling: 4, downloadLogCeiling: 5,
  activityHalfLifeDays: 90, freshnessHalfLifeDays: 30,
  subpathStars: 0.25, subpathActivity: 0.5, archived: 0.2,
} as const;

export function dateValue(value: string | null | undefined) {
  // Date.parse normalizes impossible days such as February 30; reject them.
  if (!value || !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value)) return 0;
  const day = value.slice(0, 10);
  const calendar = Date.parse(day);
  if (!Number.isFinite(calendar) || new Date(calendar).toISOString().slice(0, 10) !== day) return 0;
  const timestamp = Date.parse(value.length === 10 ? `${value}T00:00:00+08:00` : value);
  return Number.isFinite(timestamp) ? timestamp : 0;
}

/** 0–100 discovery score; editorial selection deliberately contributes no bonus. */
export function rankingScore(plugin: DirectoryPlugin, now: number) {
  const github = plugin.metrics.github;
  const logSignal = (value: number | undefined, ceiling: number) =>
    Number.isFinite(value) ? Math.min(1, Math.log10(1 + Math.max(0, value!)) / ceiling) : 0;
  const decay = (value: string | null | undefined, halfLife: number) => {
    const timestamp = dateValue(value);
    if (!timestamp || timestamp > now) return 0;
    return 2 ** (-(now - timestamp) / (86400000 * halfLife));
  };
  // Repository-wide signals are weaker evidence for a plugin in a subdirectory.
  const stars = logSignal(github?.stars, rankingWeights.starLogCeiling) * (plugin.subpath ? rankingWeights.subpathStars : 1);
  const downloads = logSignal(plugin.metrics.npm.downloads?.count, rankingWeights.downloadLogCeiling);
  const popularity = Math.max(stars, downloads);
  const activity = decay(github?.pushedAt, rankingWeights.activityHalfLifeDays) * (plugin.subpath ? rankingWeights.subpathActivity : 1);
  const freshness = decay(plugin.addedAt, rankingWeights.freshnessHalfLifeDays);
  return (rankingWeights.popularity * popularity + rankingWeights.activity * activity + rankingWeights.freshness * freshness) * (github?.archived ? rankingWeights.archived : 1);
}
