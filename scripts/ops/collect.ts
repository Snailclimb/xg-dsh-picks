import { rename, rm, writeFile } from "node:fs/promises";
import { liveRepositoryCountsFile } from "../data/live-repository-counts";
import { runDaily } from "../catalog/daily";
import { closeCatalogDatabase } from "../../src/server/catalog/db";

async function main() {
  const discoverCandidates = process.env.CATALOG_DISCOVERY_ENABLED === "1";
  const publishAs = discoverCandidates ? process.env.CATALOG_ADMISSION_ADMIN?.trim() : undefined;
  const options = { due: true, discoverCandidates, countsFile: liveRepositoryCountsFile, publishAs };
  let result = await runDaily(options);
  // Each slice commits its own observations and discovery cursor. Bound the catch-up window
  // and leave an unfinished last slice visible to health checks.
  for (let slice = 1; slice < 8 && !publishAs && result.continueAfterBudget === true; slice++) {
    console.log(JSON.stringify({ checkpoint: result.runId, requests: result.requests }));
    result = await runDaily(options);
  }
  console.log(JSON.stringify(result));
  const path = "/var/lib/dsh-picks/collection.json";
  const tmp = path + "." + process.pid;
  try {
    await writeFile(tmp, JSON.stringify({ completedAt: new Date().toISOString(), ...result }), { mode: 0o600, flag: "wx" });
    await rename(tmp, path);
  } finally { await rm(tmp, { force: true }); }
}
void main().catch((error) => {
  console.error("CATALOG_COLLECTION_FAILED", error instanceof Error ? error.message : "");
  process.exitCode = 1;
}).finally(closeCatalogDatabase);
