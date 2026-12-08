import { randomUUID } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";
import { recordWorkerReady } from "../ops/worker-ready";
import { verifyServingRelease } from "../ops/release-site";
import { parseArgs } from "node:util";
import { closeDatabase } from "../../src/server/community/db";
import { closeCatalogDatabase } from "../../src/server/catalog/db";
import { syncPluginUpdates } from "../../src/server/community/update-sync";

async function heartbeat(result: object) {
  const path = process.env.DSH_UPDATES_HEARTBEAT;
  if (!path) return;
  const tmp = path + "." + randomUUID();
  try {
    await writeFile(tmp, JSON.stringify({ completedAt: new Date().toISOString(), ...result }) + "\n", { mode: 0o600, flag: "wx" });
    await rename(tmp, path);
  } finally { await rm(tmp, { force: true }); }
}

async function main() {
  const { values } = parseArgs({ options: { watch: { type: "boolean" }, force: { type: "boolean" } } });
  let ready = false;
  let stopping = false;
  let wake: (() => void) | undefined;
  const stop = () => { stopping = true; wake?.(); };
  process.once("SIGINT", stop); process.once("SIGTERM", stop);
  try {
    do {
      const site = process.env.DSH_RELEASE_SITE_URL;
      const releaseId = site ? await verifyServingRelease(site) : null;
      if (values.watch && !ready && releaseId) {
        await recordWorkerReady();
        ready = true;
      }
      const result = await syncPluginUpdates({ token: process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim(), force: values.force, releaseId: releaseId ?? undefined });
      await heartbeat({ releaseId, ...result });
      console.log(JSON.stringify({ task: "plugin-updates", releaseId, ...result }));
      if (!values.watch) { if (result.failed || result.deferred) process.exitCode = 1; break; }
      if (!stopping) await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 60_000);
        wake = () => { clearTimeout(timer); resolve(); };
      });
    } while (!stopping);
  } finally { await Promise.all([closeDatabase(), closeCatalogDatabase()]); }
}
void main().catch((error: unknown) => {
  if (error instanceof Error && /^(INVALID_RELEASE_SITE|FROZEN_RELEASE_REQUIRED|RELEASE_SITE_UNAVAILABLE|RELEASE_IDENTITY_MISMATCH|ACTIVE_CATALOG_RELEASE_MISMATCH)$/.test(error.message)) {
    console.error(error.message);
  } console.error("插件更新同步失败，请检查数据库迁移、网络及 GitHub 配额。"); process.exitCode = 1; });
