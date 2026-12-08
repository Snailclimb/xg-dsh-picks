import type { Plugin } from "../data/catalog-types";
import { githubRepositoryOwner } from "../data/plugin-icon-shared";

/** Input must be the complete published catalog, never a filtered directory. */
export function indexAuthors(plugins: readonly Plugin[]) {
  const authors = new Map<string, { account: string; plugins: Plugin[] }>();
  for (const plugin of plugins) {
    const owner = githubRepositoryOwner(plugin.repositoryUrl);
    if (!owner) continue;
    const key = owner.toLowerCase();
    const author = authors.get(key) ?? { account: owner, plugins: [] };
    author.plugins.push(plugin);
    authors.set(key, author);
  }
  return authors;
}

export function authorHref(account: string) {
  return `/authors/${encodeURIComponent(account.toLowerCase())}`;
}

export function showAuthorDirectory(count: number) {
  return count > 2;
}

export const authorPageSize = 24;

export function authorPage(value: string | string[] | undefined, total: number) {
  const pages = Math.max(1, Math.ceil(total / authorPageSize));
  const requested = typeof value === "string" && /^[1-9]\d*$/.test(value) ? Number(value) : 1;
  const page = Math.min(requested, pages);
  return { page, pages, offset: (page - 1) * authorPageSize };
}
