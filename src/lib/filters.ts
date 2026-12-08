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

export function findPlugins<T extends DirectoryPlugin>(plugins: readonly T[], filters: Filters, favorites: ReadonlySet<string>, now = Date.now(), registry: readonly CategoryDefinition[] = categoryRegistry) {
  const terms = normalize(filters.query).split(/\s+/u).filter(Boolean);
  const task = taskSearch(terms.join(""));
  const matches = plugins.flatMap((plugin) => {
    if (filters.category && plugin.category !== filters.category) return [];
    if (filters.saved && !favorites.has(plugin.id)) return [];
    if (filters.featured && !plugin.featured) return [];

    const name = normalize(plugin.name);
    const searchable = normalize([
      plugin.name, plugin.author, plugin.summary,
      resolveCategory(registry, plugin.category)?.label,
      ...plugin.tags, ...plugin.aliases,
    ].join(" "));
    const literalMatch = terms.every((term) => searchable.includes(term));
    const purpose = task && normalize([plugin.name, plugin.shortDescription || plugin.summary, ...plugin.tags, ...plugin.aliases].join(" "));
    const taskMatch = task && purpose ? task.keywords.every(group => group.some(word => purpose.includes(word))) : false;
    if (!literalMatch && !taskMatch) return [];

    const nameHits = terms.filter((term) => name.includes(term)).length;
    return [{ plugin, nameHits, taskMatch }];
  });

  const order = filters.sort;
  if (order === "recommended") {
    return matches.sort((a, b) => b.nameHits - a.nameHits || Number(b.taskMatch) - Number(a.taskMatch) ||
      rankingScore(b.plugin, now) - rankingScore(a.plugin, now) || a.plugin.id.localeCompare(b.plugin.id)).map(({ plugin }) => plugin);
  }
  if (order === "newest") {
    return matches.sort(({ plugin: a }, { plugin: b }) =>
      dateValue(b.addedAt) - dateValue(a.addedAt) || a.id.localeCompare(b.id)
    ).map(({ plugin }) => plugin);
  }
  return matches.sort(({ plugin: a }, { plugin: b }) => {
    const first = sortMetric(a, order)?.value ?? -1;
    const second = sortMetric(b, order)?.value ?? -1;
    return second - first || (a.id < b.id ? -1 : 1);
  }).map(({ plugin }) => plugin);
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
