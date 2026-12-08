import type { DirectoryPlugin, GitHubMetrics, Plugin } from "../data/catalog-types";

export function directoryGitHub(github: GitHubMetrics | null) {
  return github && { stars: github.stars, pushedAt: github.pushedAt, archived: github.archived, lastSuccessAt: github.lastSuccessAt };
}

export function directoryPlugin({ id, name, author, repositoryUrl, subpath, summary, shortDescription, category, tags, aliases, featured, addedAt, metrics }: Plugin, categoryLabel?: string): DirectoryPlugin {
  const { github, npm: { downloads } } = metrics;
  const end = downloads?.end?.trim() || undefined;
  return {
    id, name, author, repositoryUrl, subpath, summary, shortDescription, category, categoryLabel, tags, aliases, featured, addedAt,
    metrics: {
      github: directoryGitHub(github),
      npm: { downloads: downloads && { count: downloads.count, ...(end ? { end } : {}), lastSuccessAt: downloads.lastSuccessAt } },
    },
  };
}
