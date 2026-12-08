// File-mode snapshots are loaded on the server and passed through CatalogPresentation.
import iconData from "./generated/plugin-icons.json";
import avatarData from "./generated/author-avatars.json";
import { fallbackIcon, githubRepositoryOwner, resolveIconFor, type IconManifest, type PluginIconKey } from "./plugin-icon-shared";
export * from "./plugin-icon-shared";

export const generatedIconManifest = iconData as IconManifest;
export const authorLogos = generatedIconManifest.authorLogos;
export const iconByPlugin = generatedIconManifest.iconByPlugin;
export const generatedAvatars = Object.fromEntries(Object.entries(avatarData as Record<string, { path: string }>).map(([owner, avatar]) => [owner, avatar.path]));

export function githubOwnerAvatar(repositoryUrl?: string): string | undefined {
  const owner = githubRepositoryOwner(repositoryUrl)?.toLowerCase();
  return owner ? generatedAvatars[owner] : undefined;
}

export function pluginIconKey(plugin: { id: string; category: string }): PluginIconKey {
  return iconByPlugin[plugin.id] ?? fallbackIcon(plugin.category);
}

export function pluginIconFor(plugin: { id: string; category: string }) {
  return resolveIconFor(plugin, generatedIconManifest);
}
