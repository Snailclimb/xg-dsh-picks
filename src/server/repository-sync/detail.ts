import { AdminError } from "../admin/http";
import type { AdminIdentity } from "../admin/auth";
import { catalogDbEnabled } from "../catalog/config";
import { schedulerEnabled } from "./config";
import { findRun, isRunId, pendingRun, staleRun } from "./runs";
import { retryableStatuses } from "./schema";

export async function repositoryRunDetail(id: string, identity: AdminIdentity) {
  if (!isRunId(id)) throw new AdminError(404, "NOT_FOUND");
  if (!catalogDbEnabled()) throw new AdminError(503, "UNAVAILABLE");
  const run = await findRun(id);
  if (!run) throw new AdminError(404, "NOT_FOUND");
  const enabled = schedulerEnabled();
  return { run: { ...run, queuedAt: run.queuedAt.toISOString(), startedAt: run.startedAt?.toISOString(),
    heartbeatAt: run.heartbeatAt?.toISOString(), finishedAt: run.finishedAt?.toISOString(), cooldownUntil: run.cooldownUntil?.toISOString() },
    schedule: { availability: "ready" as const, enabled }, pending: pendingRun(run), stale: staleRun(run),
    canRetry: enabled && identity.role === "admin" && retryableStatuses.includes(run.status) };
}
