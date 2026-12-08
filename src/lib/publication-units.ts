import type { DirectoryGroup, Plugin } from "../data/catalog-types";

/** Explicit editorial decision: sharing a repository alone never triggers a merge. */
export function consolidatePublicationUnits(published: readonly Plugin[], groups: readonly DirectoryGroup[]) {
  const byId = new Map(published.map(plugin => [plugin.id, plugin]));
  const membersBySuite = new Map<string, Plugin[]>();
  const redirects = new Map<string, string>();
  for (const group of groups) {
    if (group.publicationMode !== "suite" || !group.parentPluginId) continue;
    const parent = byId.get(group.parentPluginId);
    if (!parent) continue; // Never synthesize a parent from draft or private data.
    const members = group.memberIds.flatMap(id => {
      const member = byId.get(id);
      return member && id !== parent.id ? [member] : [];
    });
    membersBySuite.set(parent.id, members);
    for (const member of members) redirects.set(member.id, parent.id);
  }
  const plugins = published.filter(plugin => !redirects.has(plugin.id)).map(plugin => {
    const members = membersBySuite.get(plugin.id);
    return members?.length ? { ...plugin, aliases: [...new Set([
      ...plugin.aliases, ...members.flatMap(member => [member.name, ...member.tags, ...member.aliases]),
    ])] } : plugin;
  });
  return { plugins, membersBySuite, redirects };
}
