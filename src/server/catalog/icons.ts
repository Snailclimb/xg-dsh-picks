import { pluginIconKey } from "../../data/plugin-icons";
import type { PluginIconConfig, ReleaseInputPackage } from "./schema";

export function categoryFallbackIcon(category: string): PluginIconConfig {
  return { kind: "icon", key: pluginIconKey({ id: "", category }) };
}

/**
 * Explicit default icon for a new draft: keep the baseline logo when its
 * asset is frozen in the input package, otherwise use the category icon.
 */
export function baselineIcon(pkg: ReleaseInputPackage | null, pluginId: string, category: string): PluginIconConfig {
  if (!pkg) return categoryFallbackIcon(category);
  const logo = pkg.icons.authorLogos[pluginId];
  if (logo) {
    const asset = Object.values(pkg.assets ?? {}).find((value) => value.path === logo.path);
    if (asset) {
      return {
        kind: "logo",
        sha256: asset.sha256,
        path: logo.path,
        sourceUrl: logo.sourceUrl,
        sourceLabel: logo.sourceLabel,
        basis: logo.basis,
        checkedAt: logo.checkedAt,
      };
    }
  }
  const key = pkg.icons.iconByPlugin[pluginId];
  return key ? { kind: "icon", key } : categoryFallbackIcon(category);
}
