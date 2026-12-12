import type { Plugin } from "../data/catalog-types";

type Source = Pick<Plugin, "id" | "category" | "name" | "author" | "repositoryUrl" | "summary" | "shortDescription" | "featured">;
const cardCount = 4;

function card({ id, name, author, repositoryUrl, shortDescription, summary }: Source) {
  return { id, name, author, repositoryUrl, summary: shortDescription || summary };
}

export function categoryRecommendations(plugins: readonly Source[], current: Pick<Plugin, "id" | "category">) {
  const featured: Source[] = [];
  const regular: Source[] = [];
  for (const plugin of plugins) {
    if (plugin.category !== current.category || plugin.id === current.id) continue;
    if (plugin.featured) featured.push(plugin);
    else regular.push(plugin);
  }

  // Keep every candidate that can appear as the session rotates through the pool.
  const byId = (a: Source, b: Source) => a.id.localeCompare(b.id, "en");
  const featuredOnly = featured.length >= cardCount;
  const pinned = featuredOnly ? [] : featured.sort(byId).map(card);
  const pool = (featuredOnly ? featured : regular).sort(byId).map(card);
  const slots = Math.min(cardCount - pinned.length, pool.length);
  return { pinned, pool, featuredOnly, slots };
}
