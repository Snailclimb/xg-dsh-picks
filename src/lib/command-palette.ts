import type { CategoryDefinition } from "@/data/category-ids";
import type { DirectoryPlugin } from "@/data/catalog-types";
import type { IconManifest } from "@/data/plugin-icons";
import { categoryRegistry } from "@/data/plugins";
import { cleanQuery, findPlugins, initialFilters, writeFilters } from "@/lib/filters";
import { pluginHref } from "@/lib/plugin-links";

export type CommandPageIcon = "home" | "trending" | "compare" | "guide" | "faq";

export type CommandPage = {
  id: string;
  title: string;
  description: string;
  href: string;
  keywords: readonly string[];
  icon: CommandPageIcon;
};

export type CommandPalettePresentation = {
  registry: readonly CategoryDefinition[];
  icons: IconManifest;
  avatars?: Record<string, string>;
};

export type CommandPaletteData = {
  plugins: readonly DirectoryPlugin[];
  presentation: CommandPalettePresentation;
};

export type CommandItem = {
  id: string;
  kind: "plugin" | "page";
  title: string;
  description: string;
  href: string;
  plugin?: DirectoryPlugin;
  page?: CommandPage;
};

export type CommandGroup = {
  id: "recent" | "plugins" | "pages";
  label: string;
  items: CommandItem[];
};

export const commandPages: readonly CommandPage[] = [
  {
    id: "home",
    title: "首页目录",
    description: "浏览全部已收录插件",
    href: "/#plugins",
    keywords: ["首页", "目录", "全部插件", "插件市场", "home", "catalog", "plugins"],
    icon: "home",
  },
  {
    id: "trending",
    title: "趋势榜",
    description: "查看本周下载量上升的插件",
    href: "/trending",
    keywords: ["趋势", "上升榜", "热门", "下载", "trending", "rising"],
    icon: "trending",
  },
  {
    id: "compare",
    title: "插件对比",
    description: "对照插件的入口、说明与安装要求",
    href: "/compare",
    keywords: ["对比", "比较", "区别", "compare", "comparison"],
    icon: "compare",
  },
  {
    id: "guide",
    title: "使用指南",
    description: "了解查找、安装、收藏与反馈",
    href: "/guide",
    keywords: ["指南", "教程", "安装", "使用", "guide", "help"],
    icon: "guide",
  },
  {
    id: "faq",
    title: "常见问题",
    description: "查看收录、标识与评分说明",
    href: "/faq",
    keywords: ["常见问题", "帮助", "评分", "收录", "faq", "questions"],
    icon: "faq",
  },
];

function normalizePageText(value: string) {
  return value.normalize("NFKC").toLowerCase();
}

function pageMatches(page: CommandPage, terms: readonly string[]) {
  const searchable = normalizePageText([page.title, page.description, ...page.keywords].join(" "));
  return terms.every(term => searchable.includes(term));
}

function pluginItem(plugin: DirectoryPlugin): CommandItem {
  return {
    id: `plugin:${plugin.id}`,
    kind: "plugin",
    title: plugin.name,
    description: plugin.shortDescription || plugin.summary,
    href: pluginHref(plugin.id),
    plugin,
  };
}

function pageItem(page: CommandPage): CommandItem {
  return {
    id: `page:${page.id}`,
    kind: "page",
    title: page.title,
    description: page.description,
    href: page.href,
    page,
  };
}

export function buildCommandGroups({
  plugins,
  recentIds,
  query,
  now = Date.now(),
  registry = categoryRegistry,
}: {
  plugins: readonly DirectoryPlugin[];
  recentIds: readonly string[];
  query: string;
  now?: number;
  registry?: readonly CategoryDefinition[];
}): CommandGroup[] {
  const cleaned = cleanQuery(query);
  if (!cleaned) {
    const byId = new Map(plugins.map(plugin => [plugin.id, plugin]));
    const recent = [...new Set(recentIds)].flatMap(id => {
      const plugin = byId.get(id);
      return plugin ? [pluginItem(plugin)] : [];
    });
    return [
      ...(recent.length ? [{ id: "recent" as const, label: "最近浏览", items: recent }] : []),
      { id: "pages", label: "常用页面", items: commandPages.map(pageItem) },
    ];
  }

  const matches = findPlugins(plugins, { ...initialFilters, query: cleaned, sort: "recommended" }, new Set(), now, registry);
  const terms = normalizePageText(cleaned).split(/\s+/u).filter(Boolean);
  const pages = commandPages.filter(page => pageMatches(page, terms));
  return [
    ...(matches.length ? [{ id: "plugins" as const, label: "插件", items: matches.map(pluginItem) }] : []),
    ...(pages.length ? [{ id: "pages" as const, label: "常用页面", items: pages.map(pageItem) }] : []),
  ];
}

export function flattenCommandGroups(groups: readonly CommandGroup[]) {
  return groups.flatMap(group => group.items);
}

export function directorySearchHref(query: string) {
  const search = writeFilters("", { ...initialFilters, query: cleanQuery(query) });
  return `/${search}#plugins`;
}
