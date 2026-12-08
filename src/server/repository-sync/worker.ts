import { and, desc, eq, ne, sql } from "drizzle-orm";
import type PgBoss from "pg-boss";
import { shanghaiDay } from "../../lib/collection-date";
import { catalogDatabase, catalogDatabaseOnClient, catalogPool } from "../catalog/db";
import { acquireCatalogSessionLock, releaseCatalogSessionLock } from "../catalog/lock";
import { collectPublishedRepositories, finishRun, type CollectionOptions, type RemainingMetrics } from "./collect";
import { defaultCron, repositoryQueue, scheduleOccurrence, scheduleQueue, scheduleTimezone, workerHeartbeatMs } from "./config";
import { createRepositoryBoss, repositoryQueueOptions } from "./queue";
import { enqueueScheduled, lockRunAdmission, openRun, pruneRepositoryHistory, withQueueTransaction } from "./runs";
import { repositorySyncRun, repositorySyncSchedule } from "./schema";

class CatalogBusy extends Error {}

type RepositoryJob = { resumeOf?: string; stalledBatches?: number; collectionDay?: string; batchThrough?: number; remaining?: RemainingMetrics };

async function beginAttempt(job: PgBoss.JobWithMetadata<RepositoryJob>) {
  return catalogDatabase().transaction(async (tx) => {
    await lockRunAdmission(tx);
    const current = await openRun(tx);
    const attempt = job.retryCount + 1;
    const now = new Date();
    if (!current && job.data?.resumeOf) {
      // A manual or scheduled run during the cooldown supersedes this delivery.
      const [latest] = await tx.select({ id: repositorySyncRun.id }).from(repositorySyncRun)
        .orderBy(desc(repositorySyncRun.queuedAt), desc(repositorySyncRun.id)).limit(1);
      if (latest?.id !== job.data.resumeOf) return null;
      await tx.insert(repositorySyncRun).values({
        id: job.id, jobId: job.id, attempt, retryOf: latest.id, trigger: "retry",
        queuedAt: job.createdOn, startedAt: now, heartbeatAt: now, status: "running",
      });
      return job.id;
    }
    if (!current || current.jobId !== job.id) return null;
    if (current.attempt > attempt || (current.attempt === attempt && current.status !== "queued")) return null;
    if (current.attempt === attempt) {
      await tx.update(repositorySyncRun).set({ status: "running", startedAt: now, heartbeatAt: now })
        .where(eq(repositorySyncRun.id, current.id));
      return current.id;
    }
    if (current.status !== "retrying") {
      await finishRun(tx, current.id, { status: "interrupted", reasonCode: "WORKER_INTERRUPTED" }, current.status);
    } else {
      await tx.update(repositorySyncRun).set({ status: "interrupted" }).where(eq(repositorySyncRun.id, current.id));
    }
    const [run] = await tx.insert(repositorySyncRun).values({
      jobId: job.id, attempt, retryOf: current.id, trigger: current.trigger, operatorId: current.operatorId,
      queuedAt: job.startAfter, startedAt: now, heartbeatAt: now, status: "running",
    }).returning({ id: repositorySyncRun.id });
    return run.id;
  });
}

async function runAttempt(boss: PgBoss, job: PgBoss.JobWithMetadata<RepositoryJob>, options: CollectionOptions) {
  const id = await beginAttempt(job);
  if (!id) return;
  const heartbeat = setInterval(() => {
    void catalogDatabase().update(repositorySyncRun).set({ heartbeatAt: new Date() })
      .where(and(eq(repositorySyncRun.id, id), eq(repositorySyncRun.status, "running")))
      .catch(() => console.error("Repository sync attempt heartbeat failed"));
  }, workerHeartbeatMs);

  try {
    const client = await (await catalogPool()).connect();
    let locked = false;
    let connectionError: Error | undefined;
    const onError = (error: Error) => { connectionError = error; };
    client.on("error", onError);
    try {
      locked = await acquireCatalogSessionLock(client);
      if (!locked) throw new CatalogBusy();
      const parentWindow = job.data?.batchThrough;
      const batchThrough = parentWindow !== undefined && options.batchThrough !== undefined &&
        shanghaiDay(new Date(parentWindow).toISOString()) === shanghaiDay(new Date(options.batchThrough).toISOString())
        ? parentWindow : options.batchThrough;
      await collectPublishedRepositories(catalogDatabaseOnClient(client), id, {
        ...options, batchThrough, remaining: batchThrough !== undefined && batchThrough === parentWindow ? job.data.remaining : undefined,
        checkLock: () => { if (connectionError) throw connectionError; },
      }, async (readyAt, progressed, remaining) => {
        const stalledBatches = progressed ? 0 : (job.data?.stalledBatches ?? 0) + 1;
        const now = Date.now();
        const collectionDay = job.data?.collectionDay ?? shanghaiDay(new Date(now).toISOString());
        const backoffMs = stalledBatches ? Math.min(3_600_000, 60_000 * 2 ** Math.min(stalledBatches - 1, 6)) : 5000;
        const startAfter = new Date(Math.max(readyAt, now + backoffMs));
        // Keep trying temporary outages through the collection day. Bound repeated
        // zero-progress budget runs and leave the next day to its scheduled task.
        if (stalledBatches > 5 && (readyAt <= now || shanghaiDay(startAfter.toISOString()) !== collectionDay)) return null;
        const queued = await boss.send(repositoryQueue, { resumeOf: id, stalledBatches, collectionDay, batchThrough, remaining }, {
          startAfter,
          db: { executeSql: (statement, values) => client.query(statement, values) },
        });
        if (!queued) throw new Error("REPOSITORY_CONTINUATION_ENQUEUE_FAILED");
        return startAfter;
      });
    } finally {
      if (locked && !connectionError) {
        try {
          await releaseCatalogSessionLock(client);
        } catch (error) {
          connectionError = error instanceof Error ? error : new Error("CATALOG_CONNECTION_LOST");
        }
      }
      client.removeListener("error", onError);
      client.release(connectionError);
    }
  } catch (error) {
    const retry = job.retryCount < job.retryLimit;
    const busy = error instanceof CatalogBusy;
    const reasonCode = busy ? "CATALOG_BUSY" : "INFRASTRUCTURE_ERROR";
    await catalogDatabase().transaction(async (tx) => {
      // The database can commit and then lose the response. A terminal record is
      // authoritative and prevents both a second observation and a false failure.
      await tx.update(repositorySyncRun).set({
        status: retry ? "retrying" : busy ? "partial" : "failed", finishedAt: new Date(), reasonCode,
      }).where(and(eq(repositorySyncRun.id, id), eq(repositorySyncRun.status, "running")));
    });
    if (!busy || retry) throw new Error(reasonCode);
  } finally {
    clearInterval(heartbeat);
  }
}

async function reconcile(boss: PgBoss) {
  await withQueueTransaction(async (tx, adapter) => {
    await lockRunAdmission(tx);
    const run = await openRun(tx);
    if (!run) return;
    const job = await boss.getJobById(repositoryQueue, run.jobId, { db: adapter, includeArchive: false });
    if (!job && run.status === "queued" && !run.startedAt) {
      // pg-boss can archive an unclaimed delivery during a long outage. The durable
      // run still owns this request. Restore its delivery under the admission lock.
      const archived = await boss.getJobById(repositoryQueue, run.jobId, { db: adapter, includeArchive: true });
      if (!archived || archived.state === "created") {
        const restored = await boss.send(repositoryQueue, archived?.data ?? {}, { id: run.jobId, db: adapter });
        if (!restored) throw new Error("REPOSITORY_QUEUE_RESTORE_FAILED");
        return;
      }
    }
    if (job && ["created", "retry", "active"].includes(job.state)) return;
    await finishRun(tx, run.id, {
      status: run.status === "running" ? "interrupted" : "failed",
      reasonCode: job ? "WORKER_INTERRUPTED" : "QUEUE_JOB_MISSING",
    }, run.status);
  });
}

export async function startRepositoryWorker(options: CollectionOptions & {
  cron: string;
  /** Consume explicitly enqueued work without registering or catching up cron. */
  scheduled?: boolean;
  queueOptions?: Partial<Omit<PgBoss.Queue, "name" | "policy" | "retryLimit">>;
}) {
  const { cron, scheduled = true } = options;
  const pool = await catalogPool();
  const boss = createRepositoryBoss(true, { executeSql: (statement, values) => pool.query(statement, values) }, scheduled);
  boss.on("error", () => console.error("Repository pg-boss operation failed"));
  try {
    const previous = await withQueueTransaction(async (tx) => {
      // Queue creation installs partitions. Serialize first boot across workers
      // before calling pg-boss's migration and queue registration APIs.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('dsh-repository-sync-init', 0))`);
      await boss.start();
      if (!await boss.getQueue(repositoryQueue)) {
        await boss.createQueue(repositoryQueue, { ...repositoryQueueOptions, ...options.queueOptions });
      }
      if (!await boss.getQueue(scheduleQueue)) {
        await boss.createQueue(scheduleQueue, {
          name: scheduleQueue, policy: "singleton", expireInSeconds: 60, retryLimit: 2, retryDelay: 5, retentionDays: 1,
        });
      }
      if (scheduled) await boss.schedule(scheduleQueue, cron, { cron }, { tz: scheduleTimezone, singletonKey: scheduleQueue });
      const previous = scheduleOccurrence(cron, "prev", new Date(Date.now() + 1));
      const today = shanghaiDay(new Date().toISOString());
      const initialCoverage = scheduled && cron === defaultCron && shanghaiDay(previous.toISOString()) === today
        ? new Date(today + "T00:00:00+08:00") : previous;
      await tx.insert(repositorySyncSchedule).values({
        cron, coveredThrough: initialCoverage,
      }).onConflictDoUpdate({
        target: repositorySyncSchedule.id,
        set: { cron, coveredThrough: initialCoverage, heartbeatAt: null },
        where: and(eq(repositorySyncSchedule.id, true), ne(repositorySyncSchedule.cron, cron)),
      });
      return previous;
    });
    const db = catalogDatabase();
    await reconcile(boss);
    // Coalesce missed ticks into the latest due tick when a worker returns.
    const covered = scheduled && await enqueueScheduled(boss, cron, previous);
    if (scheduled) await boss.work<{ cron: string }>(scheduleQueue, { includeMetadata: true, pollingIntervalSeconds: 2 }, async ([job]) => {
      try {
        const plannedCron = job.data.cron;
        await enqueueScheduled(boss, plannedCron, scheduleOccurrence(plannedCron, "prev", new Date(job.createdOn.getTime() + 1)));
      } catch {
        throw new Error("REPOSITORY_SCHEDULE_ENQUEUE_FAILED");
      }
    });
    await boss.work<RepositoryJob>(repositoryQueue, { includeMetadata: true, pollingIntervalSeconds: 2 }, async ([job]) => {
      try {
        await runAttempt(boss, job, { ...options, batchThrough: cron === defaultCron ? options.batchThrough ?? Date.now() : undefined });
      } catch {
        // pg-boss persists handler errors in its job output.
        throw new Error("REPOSITORY_SYNC_ATTEMPT_FAILED");
      }
    });

    let maintenance: Promise<void> | undefined;
    let nextPrune = 0;
    let nextOccurrence = scheduled ? (covered ? scheduleOccurrence(cron, "next", previous) : previous) : null;
    function tick() {
      return maintenance ??= (async () => {
        await db.update(repositorySyncSchedule).set({ heartbeatAt: new Date() })
          .where(eq(repositorySyncSchedule.cron, cron));
        await reconcile(boss);
        // A suspended host can miss pg-boss's cron delivery without restarting.
        // Give the regular delivery a minute, then cover the latest elapsed occurrence.
        const now = new Date();
        if (nextOccurrence && now.getTime() >= nextOccurrence.getTime() + 60_000) {
          if (await enqueueScheduled(boss, cron, scheduleOccurrence(cron, "prev", now))) nextOccurrence = scheduleOccurrence(cron, "next", now);
        }
        if (Date.now() >= nextPrune) {
          await pruneRepositoryHistory();
          nextPrune = Date.now() + 60 * 60 * 1000;
        }
      })().finally(() => { maintenance = undefined; });
    }
    await tick();
    const interval = setInterval(() => void tick().catch(() => console.error("Repository worker maintenance failed")), workerHeartbeatMs);
    let stopping: Promise<void> | undefined;
    return {
      boss,
      stop() {
        return stopping ??= (async () => {
          clearInterval(interval);
          await maintenance?.catch(() => undefined);
          await boss.stop({ graceful: true, timeout: 660_000 });
        })();
      },
    };
  } catch (error) {
    await boss.stop({ graceful: false });
    throw error;
  }
}
