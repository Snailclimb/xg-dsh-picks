import { AdminError } from "../admin/http";
import { catalogMode } from "./config";
import { activeBaseline } from "./store";

/** Stage 2 endpoints are dark unless the database edit mode is explicitly on. */
export function requireCatalogDb() {
  if (catalogMode() !== "db") throw new AdminError(409, "CATALOG_DB_REQUIRED");
}

/** Writes require a built, active baseline so rollback and baselines are real. */
export async function requireBaseline() {
  const baseline = await activeBaseline();
  if (!baseline) {
    throw new AdminError(409, "BASELINE_REQUIRED", undefined, {
      hint: "先运行 npm run catalog:release -- baseline --port 3224 --state-root <目录> --as <管理员>，在 3224 建立受管基线",
    });
  }
  return baseline;
}
