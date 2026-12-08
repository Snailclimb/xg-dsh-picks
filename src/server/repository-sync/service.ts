import { spawn, type ChildProcess } from "node:child_process";
import { sql } from "drizzle-orm";
import { recordAudit } from "../admin/audit";
import type { AdminIdentity } from "../admin/auth";
import { assertActorLive, lockRoleGuard } from "../admin/guard";
import { AdminError } from "../admin/http";
import { catalogDbEnabled } from "../catalog/config";
import { catalogDatabase, type CatalogTransaction } from "../catalog/db";
import { idempotent } from "../catalog/idempotency";
import { schedulerEnabled, startWorkerAction, workerOnlineMs } from "./config";
import { repositorySyncSchedule } from "./schema";

const runtime = globalThis as typeof globalThis & {
  repositoryWorkerChild?: ChildProcess;
  repositoryWorkerMonitor?: NodeJS.Timeout;
};

function launchWorker() {
  const child = spawn(process.execPath, ["--import", "tsx", "scripts/tasks/repository-worker.ts"], {
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  runtime.repositoryWorkerChild = child;
  return new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill();
      reject(new AdminError(503, "REPOSITORY_WORKER_START_FAILED"));
    }, 15_000);
    function closed() {
      clearTimeout(timeout);
      if (runtime.repositoryWorkerChild === child) delete runtime.repositoryWorkerChild;
      reject(new AdminError(503, "REPOSITORY_WORKER_START_FAILED"));
    }
    child.once("error", closed);
    child.once("exit", (code, signal) => {
      if (code !== 0) console.error("仓库 Worker 退出", { pid: child.pid, code, signal });
      closed();
    });
    child.once("message", message => {
      if (message === "repository-worker-ready") {
        clearTimeout(timeout);
        resolve();
      }
    });
  });
}

async function ensureWorker(tx: CatalogTransaction) {
  // Hold the lock until the child has registered consumers and written its first heartbeat.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('dsh-repository-worker-start', 0))`);
  const [schedule] = await tx.select({ heartbeat: repositorySyncSchedule.heartbeatAt }).from(repositorySyncSchedule);
  if (schedule?.heartbeat && Date.now() - schedule.heartbeat.getTime() <= workerOnlineMs) return { started: false };
  if (runtime.repositoryWorkerChild) throw new AdminError(503, "REPOSITORY_WORKER_HEARTBEAT_STALE");
  await launchWorker();
  return { started: true };
}

export async function startWorkerFromAdmin(actor: AdminIdentity, key: string) {
  if (!schedulerEnabled()) throw new AdminError(409, "REPOSITORY_SCHEDULER_DISABLED");
  return catalogDatabase().transaction(async tx => {
    await lockRoleGuard(tx, false);
    const live = await assertActorLive(tx, actor);
    return idempotent(tx, { actorId: live.id, action: startWorkerAction, key }, {}, async () => {
      const result = await ensureWorker(tx);
      await recordAudit({
        actor: { type: "admin", id: live.id, name: live.name }, action: startWorkerAction,
        targetType: "repository-sync", result: "success", detail: result,
      }, tx);
      return result;
    });
  });
}

export function superviseRepositoryWorker() {
  if (!catalogDbEnabled() || !schedulerEnabled() || runtime.repositoryWorkerMonitor) return;
  let checking = false;
  async function check() {
    if (checking || runtime.repositoryWorkerChild) return;
    checking = true;
    try {
      await catalogDatabase().transaction(ensureWorker);
    } catch {
      console.error("仓库 Worker 启动检查失败，30 秒后重试。请检查数据库迁移、连接和调度配置。");
    } finally {
      checking = false;
    }
  }
  runtime.repositoryWorkerMonitor = setInterval(() => void check(), 30_000).unref();
  void check();
}
