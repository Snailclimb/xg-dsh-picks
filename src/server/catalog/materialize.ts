import { resolveIconFor, type AuthorLogo, type IconManifest } from "../../data/plugin-icons";

/**
 * Materializes a resolved icon in the historical property order. The public
 * fingerprint hashes JSON insertion order, so every path that stores an icon
 * manifest (export, database round-trip, generated JSON) must use this shape.
 */
export function materializeIconFor(plugin: { id: string; category: string }, manifest: IconManifest) {
  const resolved = resolveIconFor(plugin, manifest);
  if (resolved.kind === "icon") return { kind: "icon" as const, key: resolved.key };
  const logo: AuthorLogo = {
    path: resolved.logo.path,
    sourceUrl: resolved.logo.sourceUrl,
    sourceLabel: resolved.logo.sourceLabel,
    checkedAt: resolved.logo.checkedAt,
    basis: resolved.logo.basis,
  };
  return { kind: "logo" as const, logo };
}

/** Fixed key order for the generated icon manifest file. */
export function materializeManifest(manifest: IconManifest): IconManifest {
  const iconByPlugin = Object.fromEntries(Object.entries(manifest.iconByPlugin).sort(([a], [b]) => a.localeCompare(b)));
  const authorLogos = Object.fromEntries(Object.entries(manifest.authorLogos)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, logo]) => [id, {
      path: logo.path,
      sourceUrl: logo.sourceUrl,
      sourceLabel: logo.sourceLabel,
      checkedAt: logo.checkedAt,
      basis: logo.basis,
    }]));
  return { iconByPlugin, authorLogos };
}
