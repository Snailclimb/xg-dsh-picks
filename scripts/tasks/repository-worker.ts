import { recordWorkerReady } from "../ops/worker-ready";
import { catalogDbEnabled } from "../../src/server/catalog/config";
import { closeCatalogDatabase } from "../../src/server/catalog/db";
import { schedulerCron, schedulerEnabled } from "../../src/server/repository-sync/config";
import { startRepositoryWorker } from "../../src/server/repository-sync/worker";
import config from "../data/config.json";
import { configSchema } from "../data/schema";

async function main() {
  if (!schedulerEnabled()) {
    console.log("仓库更新调度已关闭。");
    return;
  }
  if (!catalogDbEnabled()) throw new Error("CATALOG_DB_REQUIRED");
  const cron = schedulerCron();
  const token = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim();
  const worker = await startRepositoryWorker({ cron, token, config: configSchema.parse(config) });
  try {
    await recordWorkerReady();
  } catch (error) {
    await worker.stop();
    throw error;
  }
  console.log("仓库更新 worker 已启动，计划 " + cron + "（Asia/Shanghai）。");
  const stop = () => void worker.stop().then(closeCatalogDatabase).catch(() => {
    console.error("仓库更新 worker 停止失败。");
    process.exitCode = 1;
  }).finally(() => { if (process.connected) process.disconnect?.(); });
  // A worker launched by the web server shares its lifetime, including abrupt parent exits.
  if (process.send) {
    process.once("disconnect", stop);
    if (process.connected) process.send("repository-worker-ready");
    else stop();
  }
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

main().catch(async () => {
  console.error("仓库更新 worker 启动失败。请检查数据库模式、迁移、连接权限和计划配置。");
  await closeCatalogDatabase();
  process.exitCode = 1;
});
