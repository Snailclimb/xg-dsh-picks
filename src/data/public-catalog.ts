import { resolveCategory, type CategoryDefinition } from "./category-ids";
import { categoryRegistry } from "./plugins";
import { consolidatePublicationUnits } from "../lib/publication-units";
import { consolidateSuites, workbenchSuite } from "./suite-consolidations";
import type { Catalog, DirectoryGroup, Plugin } from "./catalog-types";
import catalogData from "./generated/catalog.json";
import groupData from "../../content/plugins/groups.json";

export function createPublicCatalog(components: readonly Plugin[], groups: readonly DirectoryGroup[], registry: readonly CategoryDefinition[]) {
  const workbench = groups.find(group => group.id === "dsh-workbench")?.publicationMode
    ? { plugins: [...components], members: [] }
    : consolidateSuites(components);
  const consolidated = consolidatePublicationUnits(workbench.plugins, groups);
  if (workbench.members.length) {
    consolidated.membersBySuite.set(workbenchSuite.id, workbench.members);
    for (const member of workbench.members) consolidated.redirects.set(member.id, workbenchSuite.id);
  }
  const publicPlugins = consolidated.plugins.map(plugin => {
    const category = resolveCategory(registry, plugin.category)?.id;
    return category && category !== plugin.category ? { ...plugin, category } : plugin;
  });
  const publicSuiteMembers = (id: string) => consolidated.membersBySuite.get(id) ?? [];
  const suiteMembers = publicSuiteMembers(workbenchSuite.id);
  const legacyById = new Map([...consolidated.membersBySuite.values()].flat().map(plugin => [plugin.id, plugin]));
  const canonicalPluginId = (id: string) => consolidated.redirects.get(id) ?? id;
  const pluginsById = new Map(publicPlugins.map(plugin => [plugin.id, plugin]));
  const publicPlugin = (id: string) => pluginsById.get(id) ?? legacyById.get(id);
  const publicPluginRedirect = (id: string) => legacyById.has(id)
    ? `/plugins/${canonicalPluginId(id)}?component=${encodeURIComponent(id)}` : undefined;
  const publicGroups = groups.filter(group => group.publicationMode !== "suite" && (!suiteMembers.length || group.id !== "dsh-workbench"))
    .map(({ id, name, kind, parentPluginId, memberIds, standaloneIds, reason, publicationMode }) => ({
      id, name, kind, parentPluginId, memberIds, standaloneIds, reason, publicationMode,
    }));
  return { publicPlugins, publicGroups, publicPlugin, publicPluginRedirect, publicSuiteMembers, suiteMembers, canonicalPluginId,
    publicCommunityPluginIds: [...pluginsById.keys(), ...legacyById.keys()] };
}

// File mode retains the checked-in, independently buildable catalog.
export const publishedComponentPlugins = (catalogData as unknown as Catalog).plugins;
export const fileCatalog = createPublicCatalog(publishedComponentPlugins, groupData as DirectoryGroup[], categoryRegistry);
export const { publicPlugins, publicGroups, publicPlugin, publicPluginRedirect, publicSuiteMembers, suiteMembers,
  canonicalPluginId, publicCommunityPluginIds } = fileCatalog;
