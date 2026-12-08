export type CatalogMode = "file" | "db";

/**
 * Stage 2 is opt-in. Anything other than an explicit `db` keeps the stage 1
 * file pipeline, and an unrecognized value is a hard error so a typo cannot
 * silently write files after the database became authoritative.
 */
export function catalogMode(): CatalogMode {
  const value = process.env.CATALOG_EDIT_MODE?.trim().toLowerCase();
  if (!value || value === "file") return "file";
  if (value === "db") return "db";
  throw new Error("CATALOG_EDIT_MODE_INVALID");
}

export function catalogDbEnabled() {
  return catalogMode() === "db";
}

export function catalogDatabaseUrl() {
  return process.env.DATABASE_URL?.trim() || undefined;
}

/** Advisory lock shared by admin writes, the CLI and the daily collector. */
export const catalogLockKey = 1_145_811_762;
/** Serializes candidate identity lookups across reverse alias keys. */
export const candidateLockKey = 1_145_811_763;

/** Managed stage 2 public preview port. 3213 is intentionally never a target. */
export const catalogDefaultPublicPort = 3224;
export const catalogForbiddenPort = 3213;
export function runtimeCatalogEnabled() {
  const mode = process.env.PUBLIC_CATALOG_MODE?.trim();
  if (mode && mode !== "file" && mode !== "db") throw new Error("PUBLIC_CATALOG_MODE_INVALID");
  return mode === "db";
}
