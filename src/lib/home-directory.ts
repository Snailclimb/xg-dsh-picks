import type { DirectoryGroup, DirectoryPlugin } from "../data/catalog-types";
import type { CategoryDefinition } from "../data/category-ids";
import type { IconManifest } from "../data/plugin-icon-shared";

export type FeaturedCard = Pick<DirectoryPlugin, "id" | "name" | "category" | "categoryLabel" | "author" | "repositoryUrl" |
  "shortDescription" | "summary" | "subpath"> & { stars?: number };

export const featuredPreviewSize = 6;

export function featuredCards(plugins: readonly DirectoryPlugin[]): FeaturedCard[] {
  return plugins.filter(plugin => plugin.featured).map(plugin => ({
    id: plugin.id, name: plugin.name, category: plugin.category, categoryLabel: plugin.categoryLabel,
    author: plugin.author, repositoryUrl: plugin.repositoryUrl, shortDescription: plugin.shortDescription,
    summary: plugin.shortDescription ? "" : plugin.summary, subpath: plugin.subpath, stars: plugin.metrics.github?.stars,
  }));
}

export function countCategories(plugins: readonly DirectoryPlugin[]) {
  const counts = new Map<string, number>([["", plugins.length]]);
  for (const { category } of plugins) counts.set(category, (counts.get(category) ?? 0) + 1);
  return counts;
}

export type HomeDirectory = {
  plugins: readonly DirectoryPlugin[];
  groups: readonly DirectoryGroup[];
  presentation: {
    registry: readonly CategoryDefinition[];
    icons: IconManifest;
    avatars?: Record<string, string>;
    authorCounts: Record<string, number>;
  };
};

export type HomePreview = HomeDirectory & {
  featured: FeaturedCard[];
  summary: {
    total: number;
    featuredCount: number;
    units: number;
    matches: number;
    taskCounts: Record<string, number>;
    categoryCounts: Record<string, number>;
    suggestedQuery?: string;
  };
};
