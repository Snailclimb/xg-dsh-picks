// Pure icon helpers: safe to import from client components, with no catalog snapshots.
export type PluginIconKey =
  | "agent" | "app-window" | "archive" | "audio" | "automation" | "book" | "browser" | "bug"
  | "chat" | "check" | "code" | "desktop" | "design" | "diagram" | "disk" | "files" | "github"
  | "hash" | "image" | "kanban" | "key" | "knowledge" | "language" | "library" | "map" | "memory"
  | "mobile" | "model" | "office" | "parse" | "plugin" | "prompt" | "resume" | "search" | "security"
  | "settings" | "share" | "slides" | "terminal" | "tool" | "usage" | "video" | "workflow";

export type AuthorLogo = {
  path: string;
  sourceUrl: string;
  sourceLabel: string;
  checkedAt: string;
  basis: string;
};

export type IconManifest = {
  iconByPlugin: Record<string, PluginIconKey>;
  authorLogos: Record<string, AuthorLogo>;
};

/** Derive the repository owner only from a complete public GitHub URL. */
export function githubRepositoryOwner(repositoryUrl?: string): string | undefined {
  if (!repositoryUrl) return undefined;
  try {
    const url = new URL(repositoryUrl);
    const parts = url.pathname.split("/").filter(Boolean);
    const owner = parts[0];
    if (url.protocol !== "https:" || url.hostname.toLowerCase() !== "github.com" || url.port ||
        url.username || url.password || parts.length !== 2 ||
        !/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(owner) || !parts[1]) return undefined;
    return owner;
  } catch {
    return undefined;
  }
}

export function availableIconImage(logo: string | undefined, avatar: string | undefined, failed: readonly string[]) {
  return [logo, avatar].find((src): src is string => Boolean(src && !failed.includes(src)));
}

const categoryFallback: Record<string, PluginIconKey> = {
  development: "code",
  research: "library",
  writing: "prompt",
  office: "office",
  design: "design",
  automation: "automation",
  interface: "app-window",
  conversation: "chat",
  remote: "mobile",
  integration: "plugin",
};

export function fallbackIcon(category: string) {
  return Object.hasOwn(categoryFallback, category) ? categoryFallback[category] : "app-window";
}

export const pluginIconKeys = [
  "agent", "app-window", "archive", "audio", "automation", "book", "browser", "bug",
  "chat", "check", "code", "desktop", "design", "diagram", "disk", "files", "github", "hash",
  "image", "kanban", "key", "knowledge", "language", "library", "map", "memory", "mobile",
  "model", "office", "parse", "plugin", "prompt", "resume", "search", "security", "settings",
  "share", "slides", "terminal", "tool", "usage", "video", "workflow",
] as const satisfies readonly PluginIconKey[];

const knownIcons = new Set<string>(pluginIconKeys);

export function resolveIconFor(
  plugin: { id: string; category: string },
  manifest: IconManifest,
): { kind: "logo"; logo: AuthorLogo } | { kind: "icon"; key: PluginIconKey } {
  const logo = manifest.authorLogos[plugin.id];
  if (logo) return { kind: "logo", logo };
  return { kind: "icon", key: manifest.iconByPlugin[plugin.id] ?? fallbackIcon(plugin.category) };
}

export function isPluginIconKey(value: string): value is PluginIconKey {
  return knownIcons.has(value);
}
