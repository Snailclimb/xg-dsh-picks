import PgBoss from "pg-boss";
import { catalogDatabaseUrl } from "../catalog/config";
import { repositoryQueue, runExpirySeconds, runRetryLimit } from "./config";

export function createRepositoryBoss(worker: boolean, db?: PgBoss.Db, scheduled = worker) {
  const connectionString = catalogDatabaseUrl();
  if (!connectionString) throw new Error("CATALOG_DB_REQUIRED");
  return new PgBoss({
    connectionString,
    db,
    schema: "repository_boss",
    application_name: worker ? "repository-sync-worker" : "repository-sync-web",
    schedule: scheduled,
    supervise: worker,
    migrate: worker,
    max: 4,
    deleteAfterDays: 7,
    maintenanceIntervalSeconds: 30,
    cronMonitorIntervalSeconds: 10,
    cronWorkerIntervalSeconds: 2,
  });
}

export const repositoryQueueOptions = {
  name: repositoryQueue,
  policy: "singleton",
  expireInSeconds: runExpirySeconds,
  retryLimit: runRetryLimit,
  retryDelay: 15,
  retryBackoff: true,
  retentionDays: 7,
} satisfies PgBoss.Queue;
