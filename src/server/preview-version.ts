import { createHash } from "node:crypto";

/**
 * Stable JSON for request digests (idempotency). Do not use this to fingerprint
 * published data: the published fingerprint keeps the catalog's existing
 * insertion order so old previews continue to report the same value.
 */
export function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const output: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      if (source[key] !== undefined) output[key] = canonicalJson(source[key]);
    }
    return output;
  }
  return value;
}

// The preview fingerprint covers only inputs that change published pages:
// the compiled catalog, the directory groups, the resolved icon for each
// plugin and any versioned category definitions. Historical test archives are intentionally excluded.
export function dataVersion(plugins: readonly unknown[], groups: unknown, icons: readonly unknown[], categories?: unknown) {
  return createHash("sha256").update(JSON.stringify(categories == null ? [plugins, groups, icons] : [plugins, groups, icons, canonicalJson(categories)])).digest("hex");
}

export function filePreviewVersion(version: string, paths: readonly (string | null)[]) {
  return createHash("sha256").update(JSON.stringify([version, paths])).digest("hex");
}
