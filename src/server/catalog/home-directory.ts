import { after } from "next/server";
import { selectPresentation } from "./presentation";
import { directoryPlugin } from "../../lib/directory-card";
import { directoryUnits, groupDirectory, loadedDirectory } from "../../lib/directory";
import { filterDirectory, readFilters } from "../../lib/filters";
import { countCategories, featuredCards, featuredPreviewSize, type HomeDirectory, type HomePreview } from "../../lib/home-directory";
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

export function homePreview({ plugins, groups, presentation }: HomeDirectory, search: string, now: number): HomePreview {
  const filters = readFilters(search, presentation.registry);
  const taskCounts = countCategories(plugins);
  const { results, categoryCounts, suggestedQuery } = filterDirectory(plugins, filters, new Set(), now, presentation.registry, taskCounts);
  const units = directoryUnits(results, groupDirectory(filters) ? groups : []);
  const { visible } = loadedDirectory(units, 1);
  const cards = visible.flatMap(unit => unit.type === "group" ? unit.plugins : [unit.plugin]);
  const allFeatured = featuredCards(plugins);
  const featured = allFeatured.slice(0, featuredPreviewSize);
  const totals = Object.fromEntries(taskCounts);
  return {
    plugins: cards, featured, groups: visible.flatMap(unit => unit.type === "group" ? [unit.group] : []),
    summary: { total: plugins.length, featuredCount: allFeatured.length, matches: results.length, units: units.length, taskCounts: totals,
      categoryCounts: categoryCounts === taskCounts ? totals : Object.fromEntries(categoryCounts), suggestedQuery },
    presentation: selectPresentation(presentation, [...cards, ...featured]),
  };
}
