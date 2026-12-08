import { after } from "next/server";
import { githubRepositoryOwner } from "../../data/plugin-icon-shared";
import { directoryPlugin } from "../../lib/directory-card";
import { directoryUnits, groupDirectory, loadedDirectory } from "../../lib/directory";
import { findPlugins, readFilters, shorterSearchQuery } from "../../lib/filters";
import { countCategories, featuredCards, type HomeDirectory, type HomePreview } from "../../lib/home-directory";
import { publicRepositoryMetrics, withRepositoryMetrics } from "./public-repository-metrics";
import { publicNpmObservations, withObservedNpm } from "./weekly-downloads";
import { readPublicCatalog } from "./public-runtime";

type Catalog = Awaited<ReturnType<typeof readPublicCatalog>>;
let projection: {
  catalog: Catalog;
  repositories: Awaited<ReturnType<typeof publicRepositoryMetrics>>;
  observations: Awaited<ReturnType<typeof publicNpmObservations>>;
  directory: HomeDirectory;
} | undefined;

export async function readHomeDirectory(live: boolean): Promise<HomeDirectory> {
  const catalog = await readPublicCatalog();
  const metrics = live ? publicRepositoryMetrics(catalog) : undefined;
  const npm = live ? publicNpmObservations(catalog, after) : undefined;
  if (metrics instanceof Promise) after(metrics.then(() => undefined));
  const repositories = metrics instanceof Promise ? undefined : metrics;
  const observations = npm instanceof Promise ? undefined : npm;
  // readPublicCatalog has already checked the live revision, including in-place erasure.
  if (projection?.catalog === catalog && projection.repositories === repositories && projection.observations === observations) {
    return projection.directory;
  }
  const plugins = catalog.publicPlugins.map(plugin => {
    const observed = withObservedNpm(plugin, catalog.publishedMappings.get(plugin.id), observations?.[plugin.id]);
    return directoryPlugin(withRepositoryMetrics(observed, repositories),
      catalog.registry.find(category => category.id === plugin.category)?.label);
  });
  const authorCounts = Object.fromEntries(Array.from(catalog.authors, ([owner, { plugins }]) => [owner, plugins.length]));
  const presentation = selectPresentation({ ...catalog.presentation, authorCounts }, plugins);
  const directory = { plugins, groups: catalog.publicGroups, presentation };
  projection = { catalog, repositories, observations, directory };
  return directory;
}

function selectKeys<T>(values: Record<string, T>, keys: Set<string>) {
  return Object.fromEntries(Array.from(keys).filter(key => Object.hasOwn(values, key)).map(key => [key, values[key]]));
}

function selectPresentation(presentation: HomeDirectory["presentation"], displayed: readonly { id: string; repositoryUrl: string }[]) {
  const ids = new Set(displayed.map(plugin => plugin.id));
  const owners = new Set(displayed.map(plugin => githubRepositoryOwner(plugin.repositoryUrl)?.toLowerCase() ?? ""));
  return {
    registry: presentation.registry, authorCounts: selectKeys(presentation.authorCounts, owners),
    avatars: selectKeys(presentation.avatars ?? {}, owners),
    icons: { iconByPlugin: selectKeys(presentation.icons.iconByPlugin, ids), authorLogos: selectKeys(presentation.icons.authorLogos, ids) },
  };
}

export function homePreview({ plugins, groups, presentation }: HomeDirectory, search: string, now: number): HomePreview {
  const filters = readFilters(search, presentation.registry);
  const favorites = new Set<string>();
  const results = findPlugins(plugins, filters, favorites, now, presentation.registry);
  const units = directoryUnits(results, groupDirectory(filters) ? groups : []);
  const { visible } = loadedDirectory(units, 1);
  const cards = visible.flatMap(unit => unit.type === "group" ? unit.plugins : [unit.plugin]);
  const featured = featuredCards(plugins);
  const taskCounts = Object.fromEntries(countCategories(plugins));
  const categoryMatches = filters.category && (filters.query || filters.featured || filters.saved)
    ? findPlugins(plugins, { ...filters, category: "" }, favorites, now, presentation.registry) : results;
  const query = !results.length && shorterSearchQuery(filters.query);
  return {
    plugins: cards, featured, groups: visible.flatMap(unit => unit.type === "group" ? [unit.group] : []),
    summary: { total: plugins.length, matches: results.length, units: units.length, taskCounts,
      categoryCounts: filters.query || filters.featured || filters.saved ? Object.fromEntries(countCategories(categoryMatches)) : taskCounts,
      suggestedQuery: query && findPlugins(plugins, { ...filters, query }, favorites, now, presentation.registry).length ? query : undefined },
    presentation: selectPresentation(presentation, [...cards, ...featured]),
  };
}
