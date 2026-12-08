import { checkDirectoryGroups } from "../../../scripts/data/groups";
import { compileCatalog } from "../../../scripts/data/catalog";
import { editorialRecord } from "../../../scripts/data/schema";
import type { Plugin } from "../../data/catalog-types";
import { dataVersion } from "../preview-version";
import { assertCatalogCategories, registryFromPackage } from "./category-validation";
import { materializeIconFor, materializeManifest } from "./materialize";
import type { ReleaseInputPackage } from "./schema";

export function materializePublicRelease(pkg: ReleaseInputPackage, expectedFingerprint: string) {
  const editorial = editorialRecord.array().parse(pkg.editorial);
  const registry = registryFromPackage(pkg);
  assertCatalogCategories(editorial, registry);
  const published = editorial.filter(entry => entry.publicationStatus === "published");
  const groups = checkDirectoryGroups(pkg.groups, published);
  const plugins: Plugin[] = pkg.publicPluginsJson ? JSON.parse(pkg.publicPluginsJson)
    : compileCatalog(editorial, pkg.reviews, pkg.observation.snapshot, pkg.generatedAt).plugins;
  const publishedIds = new Set(published.map(entry => entry.id));
  if (!Array.isArray(plugins) || plugins.length !== publishedIds.size || new Set(plugins.map(plugin => plugin.id)).size !== plugins.length ||
      plugins.some(plugin => !publishedIds.has(plugin.id))) throw new Error("INVALID_PUBLIC_CATALOG");
  const icons = materializeManifest(pkg.icons);
  const fingerprint = dataVersion(plugins, groups, plugins.map(plugin => materializeIconFor(plugin, icons)), pkg.categories);
  if (fingerprint !== pkg.dataFingerprint || fingerprint !== expectedFingerprint) throw new Error("FINGERPRINT_MISMATCH");
  return { plugins, groups, registry, icons, published };
}
