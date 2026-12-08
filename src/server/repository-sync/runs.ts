import { shanghaiDay } from "../../lib/collection-date";
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import type PgBoss from "pg-boss";
import { decodeAuditCursor, encodeAuditCursor, recordAudit } from "../admin/audit";
import type { AdminIdentity } from "../admin/auth";
import { assertActorLive, lockRoleGuard } from "../admin/guard";
import { AdminError } from "../admin/http";
import { catalogDbEnabled } from "../catalog/config";
import { catalogDatabase, catalogDatabaseOnClient, catalogPool, type CatalogTransaction, type CatalogWriter } from "../catalog/db";
import { idempotent } from "../catalog/idempotency";
import { adminIdempotency } from "../catalog/schema";
import { defaultCron, repositoryQueue, startWorkerAction, scheduleTimezone, schedulerCron, schedulerEnabled, scheduleOccurrence, workerOnlineMs } from "./config";
import { createRepositoryBoss } from "./queue";
import { openStatuses, repositorySyncRun, repositorySyncSchedule, retryableStatuses, runStatuses, type RepositorySyncRun, type RunStatus, type RunTrigger } from "./schema";

export const repositorySyncAction = "repository_sync.enqueue";

export function isRunId(value: string) {
  return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
}

export function pendingRun(run: RepositorySyncRun) {
  return openStatuses.includes(run.status);
}

export function staleRun(run: RepositorySyncRun, now = Date.now()) {
  return run.status === "running" && now - (run.heartbeatAt?.getTime() ?? 0) > workerOnlineMs;
}

export async function lockRunAdmission(tx: CatalogTransaction) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('dsh-repository-sync-admission', 0))`);
}

export async function withQueueTransaction<T>(action: (tx: CatalogTransaction, db: PgBoss.Db) => Promise<T>) {
  const client = await (await catalogPool()).connect();
  try {
    return await catalogDatabaseOnClient(client).transaction((tx) =>
      action(tx, { executeSql: (statement, values) => client.query(statement, values) }));
  } finally {
    client.release();
  }
}

export async function openRun(writer: CatalogWriter): Promise<RepositorySyncRun | null> {
  const [run] = await writer.select().from(repositorySyncRun).where(inArray(repositorySyncRun.status, openStatuses)).limit(1);
  return run ?? null;
}

export async function findRun(id: string, writer: CatalogWriter = catalogDatabase()): Promise<RepositorySyncRun | null> {
  const [run] = await writer.select().from(repositorySyncRun).where(eq(repositorySyncRun.id, id)).limit(1);
  return run ?? null;
}

async function enqueue(
  tx: CatalogTransaction, adapter: PgBoss.Db, boss: PgBoss,
  trigger: RunTrigger, operatorId: string | null, retryOf: string | null, batchThrough?: number,
) {
  const id = randomUUID();
  const jobId = await boss.send(repositoryQueue, { batchThrough }, { id, db: adapter });
  if (!jobId) throw new AdminError(503, "REPOSITORY_QUEUE_UNAVAILABLE");
  await tx.insert(repositorySyncRun).values({ id, jobId, attempt: 1, trigger, operatorId, retryOf, status: "queued" });
  return { runId: id, reused: false };
}

export async function enqueueFromAdmin(actor: AdminIdentity, key: string, parent: string | null) {
  if (!schedulerEnabled()) throw new AdminError(409, "REPOSITORY_SCHEDULER_DISABLED");
  return withQueueTransaction(async (tx, adapter) => {
    await lockRoleGuard(tx, false);
    const live = await assertActorLive(tx, actor);
    await lockRunAdmission(tx);
    return idempotent(tx, { actorId: live.id, action: repositorySyncAction, key }, { parent }, async () => {
      const [schedule] = await tx.select().from(repositorySyncSchedule).limit(1);
      if (!schedule) throw new AdminError(503, "REPOSITORY_QUEUE_UNAVAILABLE");
      if (parent) {
        const original = await findRun(parent, tx);
        if (!original) throw new AdminError(404, "REPOSITORY_RUN_NOT_FOUND");
        if (!retryableStatuses.includes(original.status)) throw new AdminError(409, "REPOSITORY_RUN_NOT_RETRYABLE");
      }
      const current = await openRun(tx);
      const outcome = current ? { runId: current.id, reused: true } : await enqueue(
        tx, adapter, createRepositoryBoss(false), parent ? "retry" : "manual", live.id, parent,
      );
      await recordAudit({
        actor: { type: "admin", id: live.id, name: live.name },
        action: repositorySyncAction, targetType: repositoryQueue, targetId: outcome.runId, result: "success",
        detail: { trigger: parent ? "retry" : "manual", retryOf: parent, reused: outcome.reused },
      }, tx);
      return outcome;
    });
  });
}

export async function enqueueScheduled(boss: PgBoss, cron: string, occurrence: Date) {
  return withQueueTransaction(async (tx, adapter) => {
    await lockRunAdmission(tx);
    const [state] = await tx.select().from(repositorySyncSchedule).limit(1);
    if (!state || state.cron !== cron || state.coveredThrough >= occurrence) return true;
    const day = shanghaiDay(occurrence.toISOString());
    if (cron === defaultCron) {
      // Replay today's missed slots one at a time. The watermark and the job
      // carrying its cutoff commit together, including when two workers wake up.
      if (await openRun(tx)) return false;
      const midnight = Date.parse(day + "T00:00:00+08:00");
      const next = scheduleOccurrence(cron, "next", new Date(Math.max(midnight - 1, +state.coveredThrough)));
      if (+next > +occurrence) return true;
      await enqueue(tx, adapter, boss, "scheduled", null, null, +next);
      await tx.update(repositorySyncSchedule).set({ coveredThrough: next }).where(eq(repositorySyncSchedule.id, true));
      return +next >= +occurrence;
    }
    const [covered] = await tx.select({ id: repositorySyncRun.id }).from(repositorySyncRun)
      .where(and(sql`${repositorySyncRun.startedAt} >= ${day + "T00:00:00+08:00"}::timestamptz`,
        or(sql`${repositorySyncRun.startedAt} >= ${occurrence.toISOString()}`,
          sql`${repositorySyncRun.finishedAt} >= ${occurrence.toISOString()}`))).limit(1);
    if (!covered) {
      const open = await openRun(tx);
      if (open?.startedAt && shanghaiDay(open.startedAt.toISOString()) < day) return false;
      if (!open) await enqueue(tx, adapter, boss, "scheduled", null, null);
    }
    await tx.update(repositorySyncSchedule).set({ coveredThrough: occurrence }).where(eq(repositorySyncSchedule.id, true));
    return true;
  });
}

const { id, trigger, attempt, status: runStatus, queuedAt, startedAt, finishedAt, heartbeatAt, counts } = repositorySyncRun;
const historyColumns = { id, trigger, operatorId: repositorySyncRun.operatorId, attempt, status: runStatus, queuedAt, startedAt, finishedAt, heartbeatAt, counts };

async function runHistoryPage<Row extends Pick<RepositorySyncRun, "id" | "queuedAt">>(
  status: RunStatus | undefined, cursor: string | undefined, select: (filter: SQL | undefined) => Promise<Row[]>,
) {
  const decoded = decodeAuditCursor(cursor ?? null);
  const after = decoded && isRunId(decoded.id) ? decoded : null;
  const rows = await select(and(
    status ? eq(repositorySyncRun.status, status) : undefined,
    after ? sql`(${repositorySyncRun.queuedAt}, ${repositorySyncRun.id}) < (${after.occurredAt.toISOString()}::timestamptz, ${after.id}::uuid)` : undefined,
  ));
  const items = rows.slice(0, 20);
  const last = items.at(-1);
  return { items, nextCursor: rows.length > 20 && last ? encodeAuditCursor({ occurredAt: last.queuedAt, id: last.id }) : null };
}

export function listRepositoryRuns(status?: RunStatus, cursor?: string) {
  return runHistoryPage(status, cursor, filter => catalogDatabase().select().from(repositorySyncRun)
    .where(filter).orderBy(desc(queuedAt), desc(id)).limit(21));
}

export function validRunStatus(status?: string): RunStatus | undefined {
  return runStatuses.find((value) => value === status);
}

function postgresCode(error: unknown): string | undefined {
  if (typeof error !== "object" || !error) return undefined;
  if ("code" in error && typeof error.code === "string") return error.code;
  return "cause" in error ? postgresCode(error.cause) : undefined;
}

async function scheduleState(db: CatalogWriter) {
  const cron = schedulerCron();
  const enabled = schedulerEnabled();
  const [state] = await db.select().from(repositorySyncSchedule).limit(1);
  const [latest] = await db.select().from(repositorySyncRun).orderBy(desc(queuedAt), desc(id)).limit(1);
  const current = await openRun(db);
  return {
    availability: "ready" as const, enabled, cron: state?.cron ?? cron, latest, current,
    initialized: Boolean(state), heartbeatAt: state?.heartbeatAt ?? null,
    online: Boolean(state?.heartbeatAt && Date.now() - state.heartbeatAt.getTime() <= workerOnlineMs),
    nextAt: enabled ? scheduleOccurrence(state?.cron ?? cron, "next") : null,
  };
}

function scheduleFailure(error: unknown) {
  return { availability: postgresCode(error) === "42P01" ? "migration" as const : "unavailable" as const };
}

export async function readRepositorySchedule() {
  if (!catalogDbEnabled()) return { availability: "file" as const };
  try {
    return await scheduleState(catalogDatabase());
  } catch (error) {
    return scheduleFailure(error);
  }
}

export async function repositoryTaskOverview(role: AdminIdentity["role"], status?: RunStatus, cursor?: string) {
  if (!catalogDbEnabled()) return { availability: "file" as const };
  try {
    return await catalogDatabase().transaction(async tx => {
      const view = await scheduleState(tx);
      const history = await runHistoryPage(status, cursor, filter => tx.select(historyColumns).from(repositorySyncRun)
        .where(filter).orderBy(desc(queuedAt), desc(id)).limit(21));
      return {
        availability: "ready" as const, asOf: Date.now(), enabled: view.enabled, initialized: view.initialized, online: view.online,
        schedule: (view.cron === defaultCron ? "每日 03:00–05:00 更新仓库和版本（5 批），10:00–11:30 更新下载量（4 批），每半小时一批" : view.cron) + "（" + scheduleTimezone + "）",
        canStartWorker: role === "admin" && view.enabled && !view.online,
        canRun: role === "admin" && view.enabled && view.initialized && !view.current,
        current: view.current ? { id: view.current.id, status: view.current.status, stale: staleRun(view.current) } : null, nextAt: view.nextAt?.toISOString() ?? null,
        heartbeatAt: view.heartbeatAt?.toISOString() ?? null,
        latest: view.latest ? { id: view.latest.id, status: view.latest.status, queuedAt: view.latest.queuedAt.toISOString(),
          heartbeatAt: view.latest.heartbeatAt?.toISOString() ?? null } : null,
        history: { nextCursor: history.nextCursor, items: history.items.map(run => ({
          id: run.id, trigger: run.trigger, operatorId: run.operatorId, attempt: run.attempt, status: run.status, counts: run.counts,
          queuedAt: run.queuedAt.toISOString(), startedAt: run.startedAt?.toISOString() ?? null,
          finishedAt: run.finishedAt?.toISOString() ?? null, heartbeatAt: run.heartbeatAt?.toISOString() ?? null,
        })) },
      };
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  } catch (error) {
    return scheduleFailure(error);
  }
}

export async function pruneRepositoryHistory() {
  const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  await catalogDatabase().transaction(async (tx) => {
    await lockRunAdmission(tx);
    await tx.execute(sql`
      with recursive retained(id, retry_of) as (
        select id, retry_of from ${repositorySyncRun}
          where finished_at is null or finished_at >= ${cutoff.toISOString()}
             or status in ('queued', 'running', 'retrying')
        union
        select parent.id, parent.retry_of from ${repositorySyncRun} parent
          join retained child on parent.id = child.retry_of
      )
      delete from ${repositorySyncRun}
        where finished_at < ${cutoff.toISOString()} and id not in (select id from retained)
    `);
    await tx.delete(adminIdempotency).where(and(
      inArray(adminIdempotency.action, [repositorySyncAction, startWorkerAction]), lt(adminIdempotency.createdAt, cutoff),
    ));
  });
}
