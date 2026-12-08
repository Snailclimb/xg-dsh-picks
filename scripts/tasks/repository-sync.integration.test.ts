import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { desc, eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { POST as login } from "../../src/app/admin/api/auth/login/route";
import { POST } from "../../src/app/admin/api/tasks/repository-sync/route";
import { closeAdminDatabase } from "../../src/server/admin/db";
import { adminAuditLog } from "../../src/server/admin/schema";
import { createStaff, initializeFirstAdmin } from "../../src/server/admin/staff";
import { catalogDatabase, catalogPool, closeCatalogDatabase } from "../../src/server/catalog/db";
import { acquireCatalogSessionLock, releaseCatalogSessionLock } from "../../src/server/catalog/lock";
import { adminIdempotency, catalogDiscoveryState, catalogObservation, catalogRelease, catalogReleaseState } from "../../src/server/catalog/schema";
import { defaultCron, repositoryQueue, scheduleOccurrence, scheduleQueue } from "../../src/server/repository-sync/config";
import { createRepositoryBoss } from "../../src/server/repository-sync/queue";
import { enqueueScheduled, findRun, listRepositoryRuns, openRun, pendingRun, pruneRepositoryHistory, readRepositorySchedule, repositorySyncAction } from "../../src/server/repository-sync/runs";
import { repositorySyncRun, repositorySyncSchedule } from "../../src/server/repository-sync/schema";
import { startRepositoryWorker } from "../../src/server/repository-sync/worker";
import { latestPluginObservations } from "../../src/server/catalog/weekly-downloads";
import { runDaily } from "../catalog/daily";
import { readCollectionState } from "../catalog/collection-runtime";
import rawConfig from "../data/config.json";
import { configSchema, editorialRecord, type Observations } from "../data/schema";
import { fixtureNpmResponse, fixtureQuery, fixtureRelease, fixtureUrl, repositoryResponse, repositorySample, seedRepositoryFixture } from "./repository-test-fixture";

const raw = process.env.REPOSITORY_TEST_DATABASE_URL;
const origin = "http://127.0.0.1:3246";
const customCron = "0 2 * * *";
const workerQueue = { expireInSeconds: 15, retryDelay: 1 };
const config = configSchema.parse(rawConfig);

async function until<T>(check: () => Promise<T | null | undefined>, timeout = 12_000): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const found = await check();
    if (found) return found;
    await delay(150);
  }
  assert.fail("Timed out waiting for repository sync state");
}

function request(path: string, body: unknown, cookie = "", key = randomUUID(), requestOrigin = origin) {
  return new Request(origin + path, {
    method: "POST",
    headers: { origin: requestOrigin, host: "127.0.0.1:3246", "content-type": "application/json", cookie, "idempotency-key": key },
    body: JSON.stringify(body),
  });
}

async function signIn(username: string) {
  const response = await login(request("/admin/api/auth/login", { username, password: "fixture-local-password" }));
  assert.equal(response.status, 200);
  const cookie = response.headers.getSetCookie().find((entry) => entry.startsWith("dsh-admin.session_token="));
  assert.ok(cookie);
  return cookie.split(";")[0];
}

test("repository scheduler integrates cron, worker, authorization, and observation persistence", { skip: !raw, timeout: 245_000 }, async (t) => {
  fixtureUrl(raw!, "dsh_scheduler_test");
  Object.assign(process.env, {
    DATABASE_URL: raw, CATALOG_EDIT_MODE: "db", ADMIN_AUTH_URL: origin,
    ADMIN_AUTH_SECRET: "fixture-secret-for-repository-sync-test-only",
    ADMIN_LOGIN_COMBINATION_LIMIT: "100", ADMIN_LOGIN_USERNAME_LIMIT: "100", ADMIN_LOGIN_SOURCE_LIMIT: "100",
    REPOSITORY_SCHEDULER_ENABLED: "0",
  });
  const db = catalogDatabase();
  const workers = new Set<Awaited<ReturnType<typeof startRepositoryWorker>>>();
  const start = async (cron: string, fetch: typeof globalThis.fetch, requestBudget = 300) => {
    const worker = await startRepositoryWorker({ cron, fetch, config: { ...config, requestBudget }, queueOptions: workerQueue });
    workers.add(worker);
    return worker;
  };
  const stop = async () => {
    await Promise.all([...workers].map((worker) => worker.stop()));
    workers.clear();
  };
  t.after(async () => {
    await stop();
    await Promise.all([closeAdminDatabase(), closeCatalogDatabase()]);
  });
  assert.equal((await db.execute(sql`select current_database() as name`)).rows[0].name, "dsh_scheduler_test");
  assert.equal((await readRepositorySchedule()).availability, "migration");
  await migrate(db, { migrationsFolder: "drizzle" });
  const inactive = await readRepositorySchedule();
  assert.equal(inactive.availability, "ready");
  assert.equal(inactive.enabled, false);
  assert.equal(inactive.online, false);
  const seed = await seedRepositoryFixture();

  assert.ok((await initializeFirstAdmin({ username: "admin", displayName: "验收管理员", password: "fixture-local-password", role: "admin" })).ok);
  assert.ok((await createStaff({ username: "editor", displayName: "验收编辑", password: "fixture-local-password", role: "editor" })).ok);
  const [admin, editor] = await Promise.all([signIn("admin"), signIn("editor")]);
  const route = "/admin/api/tasks/repository-sync";
  const submit = (body: unknown = {}, cookie = admin, key = randomUUID(), from = origin) => POST(request(route, body, cookie, key, from));
  assert.equal((await submit({}, "")).status, 401);
  assert.equal((await submit({}, editor)).status, 403);
  assert.equal((await submit({}, admin, randomUUID(), "https://other.invalid")).status, 403);
  assert.equal((await submit({ url: "https://other.invalid" })).status, 422);
  assert.equal((await submit({ retryOf: "not-a-uuid" })).status, 422);
  assert.equal((await submit()).status, 409);
  process.env.REPOSITORY_SCHEDULER_ENABLED = "1";

  async function enqueue(body = {}) {
    const response = await submit(body);
    assert.equal(response.status, 202, await response.clone().text());
    return (await response.json() as { runId: string }).runId;
  }
  async function getTerminal(jobId: string, timeout?: number) {
    return until(async () => {
      const [latest] = await db.select().from(repositorySyncRun).where(eq(repositorySyncRun.jobId, jobId))
        .orderBy(desc(repositorySyncRun.attempt)).limit(1);
      return latest && !pendingRun(latest) ? latest : null;
    }, timeout);
  }
  async function latestObservation() {
    return (await db.select().from(catalogObservation).orderBy(desc(catalogObservation.capturedAt), desc(catalogObservation.id)).limit(1))[0];
  }

  await t.test("manual-only worker registers no cron and does not catch up", async () => {
    const manual = await startRepositoryWorker({ cron: customCron, scheduled: false, config,
      fetch: async () => { throw new Error("Unexpected automatic request"); }, queueOptions: workerQueue });
    workers.add(manual);
    assert.equal((await manual.boss.getSchedules()).length, 0);
    assert.equal(await openRun(db), null);
    await stop();
  });

  await t.test("real cron, two workers, manual coalescing, published GitHub and npm scope and conditional samples", async () => {
    const cron = "* * * * *";
    process.env.REPOSITORY_SCHEDULER_CRON = cron;
    const paths: string[] = [];
    const validators: string[] = [];
    let active = 0;
    let concurrency = 0;
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => { releaseGate = resolve; });
    const fixture: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const npm = fixtureNpmResponse(url);
      if (npm) return npm;
      assert.equal(url.origin, "https://api.github.com");
      const id = Number(url.pathname.split("/").at(-1));
      assert.equal(url.pathname, "/repositories/" + id);
      paths.push(url.pathname);
      concurrency = Math.max(concurrency, ++active);
      try {
        if (id === 101) {
          await gate;
          return Response.json({ ...repositoryResponse(101, 180, "new-owner"), archived: true });
        }
        if (id === 102) {
          validators.push(new Headers(init?.headers).get("if-none-match") ?? "");
          return new Response(null, { status: 304 });
        }
        if (id === 103) return new Response(null, { status: 404 });
        if (id === 104) return new Response(null, { status: 502 });
        if (id === 105) return new Response(null, { status: 429, headers: { "retry-after": "120" } });
        assert.fail("unexpected repository " + id);
      } finally {
        active--;
      }
    };
    try {
      const started = await Promise.allSettled([start(cron, fixture), start(cron, fixture)]);
      for (const result of started) if (result.status === "rejected") throw result.reason;
      const [worker] = [...workers];
      assert.equal((await worker.boss.getSchedules()).filter((row) => row.name === scheduleQueue).length, 1);
      const run = await until(async () => {
        const current = await openRun(db);
        return current?.status === "running" && paths.length > 0 ? current : null;
      }, 76_000);
      assert.equal(run.trigger, "scheduled");
      await until(async () => await worker.boss.getQueueSize(scheduleQueue, { before: "cancelled" }) > 0 || null);
      const key = randomUUID();
      const submissions = await Promise.all([submit({}, admin, key), submit({}, admin, key), submit()]);
      const bodies = await Promise.all(submissions.map(async (response) => {
        assert.equal(response.status, 200);
        return response.json() as Promise<{ runId: string; reused: boolean; replay: boolean }>;
      }));
      assert.ok(bodies.every((row) => row.runId === run.id && row.reused));
      assert.equal(bodies.filter((row) => row.replay).length, 1);
      assert.equal((await submit({ retryOf: run.id }, admin, key)).status, 409);
      releaseGate();
      const done = await getTerminal(run.jobId);
      assert.equal(done.status, "partial");
      assert.deepEqual(done.counts, { continuationAt: done.cooldownUntil!.getTime(), total: 10, succeeded: 3, unchanged: 1, skipped: 2, failed: 2, deferred: 2, changed: 1, blocked: 0, npmDownloadPackages: 1, npmDownloadPendingPackages: 0, npmMappingConflictPackages: 0, npmDownloadIntervalMs: 1000, npmDownload429: 0, npmRateLimitedPackages: 0, npmDownload429Streak: 0, npmDownloadCooldownUntil: null });
      assert.equal(done.requests, 10);
      assert.deepEqual(validators, ['"old-etag"']);
      assert.equal(concurrency, 1);
      assert.deepEqual(paths, [101, 102, 103, 104, 104, 104, 104, 105].map((id) => "/repositories/" + id));
      assert.ok(done.cooldownUntil && done.cooldownUntil.getTime() > Date.now());
      const current = await latestObservation();
      assert.equal(current.id, done.observationId);
      const { "scheduler-fixture-0": collected, ...others } = current.snapshot.plugins;
      assert.equal(collected.npm?.value?.version, "2.0.0");
      assert.equal(collected.downloads?.value?.count, 60);
      assert.deepEqual((await latestPluginObservations())?.["scheduler-fixture-0"], collected);
      assert.deepEqual(others, seed.snapshot.plugins);
      assert.deepEqual(current.snapshot.repositories["101"].release, seed.snapshot.repositories["101"].release);
      assert.equal(current.snapshot.repositories["101"].repository?.value?.owner, "new-owner");
      assert.equal(current.snapshot.repositories["101"].repository?.value?.archived, true);
      assert.equal(current.snapshot.repositories["103"].repository?.value?.stars, 103);
      assert.equal(current.snapshot.repositories["103"].repository?.errorCode, "HTTP_404");
      assert.equal(current.snapshot.repositories["104"].repository?.errorCode, "UPSTREAM");
      assert.equal(current.snapshot.repositories["102"].repository?.status, "not-modified");
      assert.equal((await db.select().from(catalogObservation)).length, 2);
      const [checkpoint] = await db.select().from(catalogDiscoveryState);
      assert.equal(readCollectionState(checkpoint.cursor).queries[fixtureQuery].cursor, 40);
      assert.equal(checkpoint.observationId, current.id);
      assert.equal((await db.select().from(catalogReleaseState))[0].activeReleaseId, fixtureRelease);
      assert.deepEqual((await db.select().from(catalogRelease))[0].inputPackage, seed.pkg);
      assert.equal((await db.select().from(adminAuditLog).where(eq(adminAuditLog.action, repositorySyncAction))).length, 2);
      process.env.ADMIN_LOGIN_COMBINATION_LIMIT = "1";
      assert.equal((await submit()).status, 429);
      process.env.ADMIN_LOGIN_COMBINATION_LIMIT = "100";
    } finally {
      releaseGate();
      await stop();
    }
  });

  process.env.REPOSITORY_SCHEDULER_CRON = customCron;
  const unexpected: typeof fetch = async () => { assert.fail("unexpected fetch"); };
  const valid: typeof fetch = async (input) => Response.json(repositoryResponse(Number(String(input).split("/").at(-1))));
  const first = (await listRepositoryRuns()).items.find((row) => row.trigger === "scheduled")!;

  await t.test("manual retry resumes from stored cooldown and retains previous observation", async () => {
    await start(customCron, unexpected);
    const id = await enqueue({ retryOf: first.id });
    const done = await getTerminal(id);
    assert.equal(done.retryOf, first.id);
    assert.equal(done.trigger, "retry");
    assert.equal(done.requests, 0);
    assert.equal(done.status, "partial");
    assert.equal(done.counts?.deferred, 4);
    assert.equal(done.cooldownUntil?.getTime(), first.cooldownUntil?.getTime());
    assert.equal(done.observationId, first.observationId);
    await stop();
  });

  await t.test("budget, repository ID verification, and unchanged HTTP 200", async () => {
    await db.update(catalogDiscoveryState).set({ cursor: { [fixtureQuery]: { cursor: 40, lastCompletedAt: null } } });
    // Make the retained 404 the oldest attempt so it receives the single request.
    const current = await latestObservation();
    const retained = current.snapshot.repositories["103"].repository!;
    retained.fetchedAt = retained.lastSuccessAt!;
    await db.update(catalogObservation).set({ snapshot: current.snapshot }).where(eq(catalogObservation.id, current.id));
    await start(customCron, async (input) => {
      assert.match(String(input), /\/repositories\/103$/);
      return Response.json(repositoryResponse(999));
    }, 1);
    const done = await getTerminal(await enqueue());
    assert.equal(done.requests, 1);
    assert.equal(done.counts?.failed, 1);
    assert.equal(done.counts?.deferred, 3);
    assert.ok(done.details.some(({ code, retained }) => code === "REPOSITORY_ID_CHANGED" && retained));
    assert.ok(done.details.some(({ code }) => code === "BUDGET"));
    await stop();
    // Advance the persisted retry time for the retained 502 in the isolated database.
    const snapshot = await latestObservation();
    snapshot.snapshot.repositories["104"].repository!.fetchedAt = new Date(Date.now() - 3_610_000).toISOString();
    await db.update(catalogObservation).set({ snapshot: snapshot.snapshot }).where(eq(catalogObservation.id, snapshot.id));
    await start(customCron, valid);
    const same = await getTerminal(await enqueue());
    assert.equal(same.counts?.succeeded, 4);
    assert.equal(same.counts?.changed, 3);
    await stop();
  });

  await t.test("all fresh and no active baseline perform zero HTTP requests", async () => {
    await start(customCron, unexpected);
    const current = await getTerminal(await enqueue());
    assert.equal(current.status, "succeeded");
    assert.equal(current.reasonCode, "NOT_DUE");
    assert.equal(current.requests, 0);
    assert.equal(current.counts?.skipped, 10);
    await db.update(catalogReleaseState).set({ activeReleaseId: null });
    const missing = await getTerminal(await enqueue());
    assert.equal(missing.status, "skipped");
    assert.equal(missing.reasonCode, "NO_BASELINE");
    assert.equal(missing.requests, 0);
    await db.update(catalogReleaseState).set({ activeReleaseId: fixtureRelease });
  });

  await t.test("a scheduled batch that stops after five requests resumes after restart", async () => {
    await stop();
    const current = await latestObservation();
    const repoIds = [101, 102, 103, 104, 105, 106];
    for (const id of repoIds) current.snapshot.repositories[id].repository = repositorySample(id);
    await db.update(catalogObservation).set({ snapshot: current.snapshot }).where(eq(catalogObservation.id, current.id));
    const paths: string[] = [];
    const fetch: typeof valid = async (input, init) => {
      paths.push(new URL(String(input)).pathname);
      return valid(input, init);
    };
    const worker = await start(customCron, fetch, 5);
    await enqueueScheduled(worker.boss, customCron, new Date());
    const [scheduled] = (await listRepositoryRuns()).items;
    assert.equal(scheduled.trigger, "scheduled");
    const first = await getTerminal(scheduled.jobId);
    assert.equal(first.requests, 5);
    assert.equal(first.counts?.deferred, 1);
    assert.equal(first.reasonCode, "CONTINUATION_SCHEDULED");
    await stop();
    await start(customCron, fetch, 1);
    const next = await until(async () => {
      const [row] = await db.select().from(repositorySyncRun).where(eq(repositorySyncRun.retryOf, first.id));
      return row?.status === "succeeded" ? row : null;
    }, 20_000);
    assert.equal(next.counts?.succeeded, 1);
    assert.deepEqual(paths.sort(), repoIds.map(id => "/repositories/" + id));
  });

  await t.test("npm throttling persists a delayed continuation and a manual run supersedes the old delivery", async () => {
    await stop();
    const current = await latestObservation();
    const downloads = current.snapshot.plugins["scheduler-fixture-0"].downloads!;
    downloads.lastSuccessAt = "2021-01-01T00:00:00.000Z";
    current.snapshot.repositories["101"].repository = repositorySample(101);
    await db.update(catalogObservation).set({ snapshot: current.snapshot }).where(eq(catalogObservation.id, current.id));

    const paths: string[] = [];
    await start(customCron, async (input, init) => {
      const url = new URL(String(input));
      paths.push(url.hostname);
      if (url.hostname === "api.npmjs.org") return new Response(null, { status: 429, headers: { "retry-after": "120" } });
      return valid(input, init);
    });
    const limited = await getTerminal(await enqueue());
    assert.equal(limited.reasonCode, "CONTINUATION_SCHEDULED");
    assert.equal(limited.counts?.deferred, 1);
    assert.deepEqual(paths.sort(), ["api.github.com", "api.npmjs.org"]);
    assert.deepEqual((await latestObservation()).snapshot.plugins["scheduler-fixture-0"].downloads, downloads);
    assert.equal(limited.counts?.npmDownload429Streak, 1);
    assert.equal(limited.counts?.npmDownloadCooldownUntil, limited.cooldownUntil!.getTime());
    await stop();

    const folder = await mkdtemp(join(tmpdir(), "download-backoff-"));
    const fixtures = join(folder, "responses.json");
    let dailyUntil: number;
    const reportDir = process.env.DSH_DATA_REPORT_DIR;
    process.env.DSH_DATA_REPORT_DIR = folder;
    try {
      await writeFile(fixtures, JSON.stringify({ "/downloads/range/last-month/dsh-prompt": {
        status: 429, headers: { "retry-after": "1" },
      } }));
      const held = await runDaily({ downloadsOnly: true, fixtures });
      assert.equal(held.requests, 0);
      const [saved] = await db.select().from(catalogDiscoveryState);
      const state = readCollectionState(saved.cursor);
      assert.equal(state.npmDownloads.consecutive429, 1);
      assert.equal(state.cooldowns["npm-downloads"], limited.cooldownUntil!.getTime());
      // Move past the first cooldown and request interval in the disposable DB.
      delete state.cooldowns["npm-downloads"];
      state.npmDownloads.nextRequestAt = 0;
      await db.update(catalogDiscoveryState).set({ cursor: { version: 1, ...state } });
      const start = Date.now();
      const probe = await runDaily({ downloadsOnly: true, fixtures });
      assert.equal(probe.requests, 1);
      const [row] = await db.select().from(catalogDiscoveryState);
      const next = readCollectionState(row.cursor);
      assert.equal(next.npmDownloads.consecutive429, 2);
      dailyUntil = next.cooldowns["npm-downloads"]!;
      assert.ok(dailyUntil >= start + 120_000);
    } finally {
      if (reportDir === undefined) delete process.env.DSH_DATA_REPORT_DIR;
      else process.env.DSH_DATA_REPORT_DIR = reportDir;
      await rm(folder, { recursive: true, force: true });
    }

    const stale = await latestObservation();
    stale.snapshot.repositories["101"].repository = repositorySample(101);
    await db.update(catalogObservation).set({ snapshot: stale.snapshot }).where(eq(catalogObservation.id, stale.id));
    await start(customCron, valid);
    const early = await getTerminal(await enqueue({ retryOf: limited.id }));
    assert.equal(early.requests, 1);
    assert.equal(early.counts?.succeeded, 1);
    assert.equal(early.counts?.npmDownload429Streak, 2);
    assert.equal(early.counts?.npmDownloadCooldownUntil, dailyUntil);
    assert.equal(early.cooldownUntil!.getTime(), dailyUntil);
    assert.equal(early.counts?.npmDownload429, 0);
    assert.equal(early.counts?.npmRateLimitedPackages, 1);
    await stop();

    const jobs = await db.execute<{ start_after: Date }>(sql`select start_after from repository_boss.job
      where data->>'resumeOf' in (${limited.id}, ${early.id})`);
    assert.equal(jobs.rows.length, 2);
    assert.ok(jobs.rows.every(row => new Date(row.start_after) >= limited.cooldownUntil!));

    // Advance both persisted timers in the disposable DB, then restart the worker.
    await db.execute(sql`update repository_boss.job set start_after = now()
      where data->>'resumeOf' in (${limited.id}, ${early.id})`);
    const [checkpoint] = await db.select().from(catalogDiscoveryState);
    const state = readCollectionState(checkpoint.cursor);
    delete state.cooldowns["npm-downloads"];
    state.npmDownloads.nextRequestAt = 0;
    await db.update(catalogDiscoveryState).set({ cursor: { version: 1, ...state } });
    const resumed: string[] = [];
    await start(customCron, async input => {
      const url = new URL(String(input));
      resumed.push(url.hostname);
      return fixtureNpmResponse(url)!;
    });
    await until(async () => {
      const [row] = await db.select().from(repositorySyncRun).where(eq(repositorySyncRun.retryOf, early.id));
      return row?.status === "succeeded" ? row : null;
    });
    assert.deepEqual(resumed, ["api.npmjs.org"]);
    const [recovered] = await db.select().from(catalogDiscoveryState);
    assert.equal(readCollectionState(recovered.cursor).npmDownloads.consecutive429, 0);
    assert.equal((await db.select().from(repositorySyncRun).where(eq(repositorySyncRun.retryOf, limited.id))).length, 1);
  });

  await t.test("one download 429 defers four packages and the queue automatically fills them after cooldown", async () => {
    await stop();
    // Start a new pacing scenario after the preceding cross-client throttle test.
    const [saved] = await db.select().from(catalogDiscoveryState);
    await db.update(catalogDiscoveryState).set({ cursor: readCollectionState(saved.cursor).queries });
    const template = editorialRecord.parse(seed.pkg.editorial[0]);
    const names = [...Array.from({ length: 52 }, (_, i) => "batch-" + i), "@example/one", "@example/two"];
    const plugins = names.map((name, i) => ({
      ...template, id: "batch-test-" + i, mapping: { ...template.mapping, npm: { ...template.mapping.npm, name } },
    }));
    const conflict = { ...template, id: "conflicting-package", mapping: {
      ...template.mapping, npm: { ...template.mapping.npm, name: "wrong-mapping" },
    } };
    await db.update(catalogRelease).set({ inputPackage: { ...seed.pkg, editorial: [...seed.pkg.editorial, ...plugins, conflict] } })
      .where(eq(catalogRelease.id, fixtureRelease));
    const calls: { names: string[]; at: number }[] = [];
    const sample = await fixtureNpmResponse(new URL("https://api.npmjs.org/downloads/range/last-month/dsh-prompt"))!.json();
    try {
      await start(customCron, async input => {
        const url = new URL(String(input));
        if (url.hostname === "registry.npmjs.org") {
          const name = decodeURIComponent(url.pathname.slice(1));
          const version = { name, version: "1.0.0", repository: name === "wrong-mapping" ? "https://github.com/example/other" : template.mapping.repositoryUrl, dsh: { bundle: { patch: ["index.js"] } } };
          return Response.json({ name, "dist-tags": { latest: version.version }, versions: { [version.version]: version } });
        }
        if (url.pathname === "/repos/example/other") return Response.json({ id: 999 });
        assert.equal(url.hostname, "api.npmjs.org");
        const packages = decodeURIComponent(url.pathname.slice("/downloads/range/last-month/".length)).split(",");
        calls.push({ names: packages, at: Date.now() });
        if (calls.length === 2) return new Response(null, { status: 429, headers: { "retry-after": "16" } });
        return Response.json(packages.length === 1 ? { ...sample, package: packages[0] } :
          Object.fromEntries(packages.map(name => [name, { ...sample, package: name }])));
      });
      const first = await getTerminal(await enqueue());
      assert.equal(first.reasonCode, "CONTINUATION_SCHEDULED");
      assert.equal(first.counts?.npmDownload429, 1);
      assert.equal(first.counts?.npmRateLimitedPackages, 4);
      assert.equal(first.counts?.deferred, 4);
      assert.equal(first.counts?.npmDownloadPackages, 56);
      assert.equal(first.counts?.npmDownloadPendingPackages, 5);
      assert.equal(first.counts?.npmMappingConflictPackages, 1);
      assert.equal(first.counts?.blocked, 2);
      assert.equal(first.counts?.failed, 0);
      assert.deepEqual(calls.map(call => call.names.length), [50, 2]);
      const before = await latestObservation();
      const done = await until(async () => {
        const [row] = await db.select().from(repositorySyncRun).where(eq(repositorySyncRun.retryOf, first.id));
        return row?.status === "partial" ? row : null;
      }, 34_000);
      assert.ok(calls[2].at >= first.cooldownUntil!.getTime());
      assert.deepEqual(calls.map(call => call.names), [names.slice(0, 50), names.slice(50, 52), names.slice(50, 52),
        [names[52]], [names[53]]]);
      assert.equal(done.reasonCode, "NPM_MAPPING_REVIEW");
      assert.equal(done.counts?.deferred, 0);
      assert.equal(done.counts?.npmDownloadPendingPackages, 1);
      assert.equal(done.counts?.npmMappingConflictPackages, 1);
      assert.equal(done.counts?.blocked, 2);
      assert.deepEqual(done.details.filter(item => item.pluginId === conflict.id), [
        { target: "wrong-mapping", pluginId: conflict.id, code: "NPM_MAPPING_CONFLICT" },
      ]);
      assert.equal((await db.execute(sql`select id from repository_boss.job where data->>'resumeOf' = ${done.id}`)).rows.length, 0);
      assert.equal(done.requests, 3);
      assert.equal(done.counts?.npmDownload429, 0);
      assert.equal(done.counts?.npmRateLimitedPackages, 0);
      assert.equal(done.counts?.succeeded, 4);
      const after = await latestObservation();
      for (const [i, plugin] of plugins.entries()) {
        const downloads = after.snapshot.plugins[plugin.id].downloads;
        assert.equal(downloads?.value?.name, names[i]);
        assert.equal(downloads?.value?.count, 60);
        if (i < 50) assert.deepEqual(downloads, before.snapshot.plugins[plugin.id].downloads);
      }
    } finally {
      await db.update(catalogRelease).set({ inputPackage: seed.pkg }).where(eq(catalogRelease.id, fixtureRelease));
    }
  });

  await t.test("an isolated upstream outage survives restart and only the failed metric is retried", async () => {
    await stop();
    await setRepositoryDue();
    const attempts: string[] = [];
    await start(customCron, async input => {
      attempts.push(new URL(String(input)).pathname);
      return new Response(null, { status: 503 });
    });
    const failed = await getTerminal(await enqueue());
    assert.deepEqual(attempts, Array(4).fill("/repositories/101"));
    assert.equal(failed.counts?.failed, 1);
    assert.equal(failed.reasonCode, "CONTINUATION_SCHEDULED");
    const before = await latestObservation();
    const retained = before.snapshot.repositories["101"].repository!;
    assert.equal(retained.value?.stars, 101);
    assert.equal(failed.counts?.continuationAt, Date.parse(retained.fetchedAt) + 3_600_000);
    await stop();

    // Deliver early once, then advance both clocks only in the disposable database.
    const releaseJob = (parent: string) => db.execute(sql`update repository_boss.job set start_after = now() where data->>'resumeOf' = ${parent}`);
    const childOf = (parent: string) => until(async () => {
      const [row] = await db.select().from(repositorySyncRun).where(eq(repositorySyncRun.retryOf, parent));
      return row?.finishedAt ? row : null;
    });
    await releaseJob(failed.id);
    const resumed: string[] = [];
    await start(customCron, async (input, init) => {
      resumed.push(new URL(String(input)).pathname);
      return valid(input, init);
    });
    const early = await childOf(failed.id);
    assert.equal(early.requests, 0);
    assert.equal(early.reasonCode, "CONTINUATION_SCHEDULED");
    assert.equal(early.counts?.continuationAt, failed.counts?.continuationAt);
    retained.fetchedAt = new Date(Date.now() - 3_610_000).toISOString();
    await db.update(catalogObservation).set({ snapshot: before.snapshot }).where(eq(catalogObservation.id, before.id));
    await releaseJob(early.id);
    const recovered = await childOf(early.id);
    assert.equal(recovered.status, "succeeded");
    assert.deepEqual(resumed, ["/repositories/101"]);
    assert.equal(recovered.counts?.continuationAt, undefined);
    await stop();
  });

  await t.test("catalog lock conflict backs off twice and ends partial", async () => {
    await start(customCron, valid);
    const holder = await (await catalogPool()).connect();
    try {
      assert.ok(await acquireCatalogSessionLock(holder));
      const result = await getTerminal(await enqueue(), 25_000);
      assert.equal(result.attempt, 3);
      assert.equal(result.status, "partial");
      assert.equal(result.reasonCode, "CATALOG_BUSY");
      const previous = await findRun(result.retryOf!);
      assert.equal(previous?.status, "interrupted");
      assert.equal(previous?.reasonCode, "CATALOG_BUSY");
      assert.equal(result.requests, 0);
    } finally {
      await releaseCatalogSessionLock(holder);
      holder.release();
    }
    await stop();
  });

  await t.test("recovery restores an expired unclaimed delivery under its original run ID", async () => {
    const id = await enqueue();
    await db.execute(sql`update repository_boss.job set keep_until = now() - interval '12 days' where id = ${id}::uuid`);
    // pg-boss retention moves unclaimed jobs into the archive, preserving state='created'.
    await db.execute(sql`with expired as (delete from repository_boss.job where id = ${id}::uuid returning *)
      insert into repository_boss.archive select expired.*, now() from expired`);
    const previous = scheduleOccurrence(customCron, "prev");
    await db.update(repositorySyncSchedule).set({ coveredThrough: new Date(previous.getTime() - 12 * 86400_000) });
    const count = (await db.select().from(repositorySyncRun)).length;
    await start(customCron, unexpected);
    const done = await getTerminal(id);
    assert.equal(done.id, id);
    assert.equal(done.trigger, "manual");
    assert.equal(done.attempt, 1);
    assert.equal(done.status, "succeeded");
    assert.equal((await db.select().from(repositorySyncRun)).length, count);
    assert.equal((await db.select().from(repositorySyncSchedule))[0].coveredThrough.getTime(), previous.getTime());
    await stop();

    // A delayed cron delivery may arrive after an older queued manual run finally finished.
    const lateTick = new Date(Date.now() + 60_000);
    await db.update(repositorySyncRun).set({
      queuedAt: new Date(lateTick.getTime() - 1000), startedAt: new Date(lateTick.getTime() + 1000),
      finishedAt: new Date(lateTick.getTime() + 2000),
    })
      .where(eq(repositorySyncRun.id, id));
    await db.update(repositorySyncSchedule).set({ coveredThrough: new Date(lateTick.getTime() - 1000) });
    await enqueueScheduled(createRepositoryBoss(false), customCron, lateTick);
    assert.equal(await openRun(db), null);
    assert.equal((await db.select().from(repositorySyncSchedule))[0].coveredThrough.getTime(), lateTick.getTime());
  });

  async function setRepositoryDue() {
    const current = await latestObservation();
    const snapshot: Observations = { ...current.snapshot, repositories: {
      ...current.snapshot.repositories, "101": { ...current.snapshot.repositories["101"], repository: repositorySample(101) },
    } };
    await db.update(catalogObservation).set({ snapshot }).where(eq(catalogObservation.id, current.id));
  }

  await t.test("commit failure rolls back observation, retries stay traceable", async () => {
    await setRepositoryDue();
    const before = await latestObservation();
    await db.execute(sql`create function dsh_reject_repository_finish() returns trigger language plpgsql as $$
      begin
        if new.status = 'succeeded' then raise exception 'fixture transaction failure'; end if;
        return new;
      end $$`);
    await db.execute(sql`create trigger dsh_reject_repository_finish before update on repository_sync_runs
      for each row execute function dsh_reject_repository_finish()`);
    try {
      await start(customCron, valid);
      const done = await getTerminal(await enqueue(), 25_000);
      assert.equal(done.attempt, 3);
      assert.equal(done.status, "failed");
      assert.equal(done.reasonCode, "INFRASTRUCTURE_ERROR");
      assert.equal((await latestObservation()).id, before.id);
      const previous = await findRun(done.retryOf!);
      assert.equal(previous?.status, "interrupted");
      assert.equal(previous?.reasonCode, "INFRASTRUCTURE_ERROR");
    } finally {
      await db.execute(sql`drop trigger dsh_reject_repository_finish on repository_sync_runs`);
      await db.execute(sql`drop function dsh_reject_repository_finish()`);
      await stop();
    }
  });

  await t.test("enqueue failure rolls back history and idempotency; completed delivery is idempotent", async () => {
    const worker = await start(customCron, valid);
    const key = randomUUID();
    const queueSize = await worker.boss.getQueueSize(repositoryQueue, { before: "cancelled" });
    await db.execute(sql`create function dsh_reject_repository_enqueue() returns trigger language plpgsql as $$
      begin raise exception 'fixture transaction failure'; end $$`);
    await db.execute(sql`create trigger dsh_reject_repository_enqueue before insert on repository_sync_runs
      for each row execute function dsh_reject_repository_enqueue()`);
    try {
      const failed = await submit({}, admin, key);
      assert.equal(failed.status, 503);
      assert.equal(await openRun(db), null);
      assert.equal(await worker.boss.getQueueSize(repositoryQueue, { before: "cancelled" }), queueSize);
      assert.equal((await db.select().from(adminIdempotency).where(eq(adminIdempotency.key, key))).length, 0);
    } finally {
      await db.execute(sql`drop trigger dsh_reject_repository_enqueue on repository_sync_runs`);
      await db.execute(sql`drop function dsh_reject_repository_enqueue()`);
    }
    const response = await submit({}, admin, key);
    assert.equal(response.status, 202);
    const { runId } = await response.json() as { runId: string };
    const result = await getTerminal(runId);
    const observationsBeforeReplay = (await db.select().from(catalogObservation)).length;
    const replay = await submit({}, admin, key);
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).runId, runId);
    assert.equal(result.counts?.succeeded, 1);
    await until(async () => (await worker.boss.getJobById(repositoryQueue, runId))?.state === "completed" || null);
    await worker.boss.deleteJob(repositoryQueue, runId);
    assert.equal(await worker.boss.send(repositoryQueue, {}, { id: runId }), runId);
    await until(async () => (await worker.boss.getJobById(repositoryQueue, runId))?.state === "completed" || null);
    assert.equal((await db.select().from(catalogObservation)).length, observationsBeforeReplay);
    await stop();
  });

  await t.test("worker SIGKILL expires attempt and restarts same job without losing history", async () => {
    await setRepositoryDue();
    const child = spawn(process.execPath, ["--import", "tsx", "scripts/tasks/repository-worker.fixture.ts", "crash"], {
      env: process.env, stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = once(child, "exit");
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data) => { stdout += data; });
    child.stderr.on("data", (data) => { stderr += data; });
    try {
      await until(async () => stdout.includes("FIXTURE_WORKER_READY") || (stderr && assert.fail(stderr)) || null);
      const id = await enqueue();
      await until(async () => stdout.includes("FIXTURE_FETCH 101") || null);
      assert.equal((await findRun(id))?.status, "running");
      child.kill("SIGKILL");
      const [, signal] = await exited;
      assert.equal(signal, "SIGKILL");
      await start(customCron, valid);
      const recovered = await getTerminal(id, 55_000);
      assert.equal(recovered.attempt, 2);
      assert.equal(recovered.status, "succeeded");
      assert.equal(recovered.retryOf, id);
      assert.equal((await findRun(id))?.status, "interrupted");
      assert.equal((await findRun(id))?.reasonCode, "WORKER_INTERRUPTED");
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exited;
      await stop();
    }
  });

  await t.test("startup coalesces missed days and 30-day retention preserves retry ancestors", async () => {
    const cutoff = new Date(0);
    const [old] = await db.insert(repositorySyncRun).values({
      jobId: randomUUID(), attempt: 1, trigger: "scheduled", status: "failed", finishedAt: cutoff, queuedAt: cutoff,
    }).returning({ id: repositorySyncRun.id });
    const [orphan] = await db.insert(repositorySyncRun).values({
      jobId: randomUUID(), attempt: 1, trigger: "scheduled", status: "failed", finishedAt: cutoff, queuedAt: cutoff,
    }).returning({ id: repositorySyncRun.id });
    await db.insert(repositorySyncRun).values({ jobId: randomUUID(), attempt: 1, trigger: "retry", status: "succeeded", finishedAt: new Date(), retryOf: old.id });
    await pruneRepositoryHistory();
    assert.ok(await findRun(old.id));
    assert.equal(await findRun(orphan.id), null);
    const now = new Date();
    const previous = scheduleOccurrence(customCron, "prev", now);
    // Remove recent history timestamps from the coalescing window, leaving the records intact.
    const before = new Date(previous.getTime() - 1);
    await db.update(repositorySyncRun).set({ queuedAt: before, startedAt: before, finishedAt: before });
    await db.update(repositorySyncSchedule).set({ coveredThrough: new Date(previous.getTime() - 4 * 86400_000) });
    const recentCount = (await db.select().from(repositorySyncRun)).length;
    await Promise.all([start(customCron, unexpected), start(customCron, unexpected)]);
    const [latest] = (await listRepositoryRuns()).items;
    assert.equal(latest.trigger, "scheduled");
    await getTerminal(latest.jobId);
    assert.equal((await db.select().from(repositorySyncRun)).length, recentCount + 1);
    await db.insert(repositorySyncRun).values(Array.from({ length: 21 }, () => ({
      jobId: randomUUID(), attempt: 1, trigger: "scheduled" as const, status: "skipped" as const, finishedAt: now, queuedAt: now,
    })));
    const page = await listRepositoryRuns("skipped");
    assert.equal(page.items.length, 20);
    assert.ok(page.nextCursor);
    const more = await listRepositoryRuns("skipped", page.nextCursor);
    const seen = new Set(page.items.map(({ id }) => id));
    assert.ok(more.items.length > 0);
    assert.ok(more.items.every(({ id, status }) => status === "skipped" && !seen.has(id)));
  });
  await t.test("10:00 download batch resumes its unfinished packages after 429, even after the next slot opens", async () => {
    await stop();
    const template = editorialRecord.parse(seed.pkg.editorial[0]);
    const names = ["ordinary-check", ...Array.from({ length: 8 }, (_, i) => "@batch/pkg-" + i)];
    const plugins = names.map((name, i) => ({ ...template, id: "timed-batch-" + i,
      mapping: { ...template.mapping, npm: { ...template.mapping.npm, name } } }));
    const sample = await fixtureNpmResponse(new URL("https://api.npmjs.org/downloads/range/last-month/dsh-prompt"))!.json();
    const calls: string[] = [];
    const fixture: typeof fetch = async input => {
      const url = new URL(String(input));
      const name = decodeURIComponent(url.pathname.split("/").at(-1)!);
      if (url.hostname === "registry.npmjs.org") {
        const version = { name, version: "1.0.0", repository: template.mapping.repositoryUrl, dsh: { bundle: { patch: ["index.js"] } } };
        return Response.json({ name, "dist-tags": { latest: version.version }, versions: { [version.version]: version } });
      }
      if (url.hostname !== "api.npmjs.org") return valid(input);
      const pkg = decodeURIComponent(url.pathname.slice("/downloads/range/last-month/".length));
      calls.push(pkg);
      if (calls.length === 2) return new Response(null, { status: 429, headers: { "retry-after": "6" } });
      return Response.json({ ...sample, package: pkg });
    };
    const tick = new Date("2030-12-06T10:00:00+08:00");
    const startBatch = async (batchThrough: number) => {
      const worker = await startRepositoryWorker({ cron: defaultCron, scheduled: false, config, fetch: fixture,
        batchThrough, downloadIntervalMs: 1000 });
      workers.add(worker);
      return worker;
    };
    try {
      await db.update(catalogRelease).set({ inputPackage: { ...seed.pkg, editorial: [...seed.pkg.editorial, ...plugins] } })
        .where(eq(catalogRelease.id, fixtureRelease));
      const worker = await startBatch(+tick);
      await db.update(repositorySyncSchedule).set({ coveredThrough: new Date(+tick - 1) });
      await enqueueScheduled(worker.boss, defaultCron, tick);
      const [row] = (await listRepositoryRuns()).items;
      const first = await getTerminal(row.jobId);
      assert.equal(first.trigger, "scheduled");
      assert.equal(first.counts?.npmDownload429, 1);
      assert.equal(first.counts?.npmRateLimitedPackages, 2);
      assert.deepEqual(calls, ["ordinary-check", "@batch/pkg-3"]);
      await stop();
      const inserted = { ...plugins[0], id: "added-during-cooldown", mapping: { ...plugins[0].mapping,
        npm: { ...plugins[0].mapping.npm, name: "@aaa/new" } } };
      await db.update(catalogRelease).set({ inputPackage: { ...seed.pkg, editorial: [...seed.pkg.editorial, inserted, ...plugins] } })
        .where(eq(catalogRelease.id, fixtureRelease));
      const restarted = await startBatch(+tick + 30 * 60_000);
      const done = await until(async () => {
        const [run] = await db.select().from(repositorySyncRun).where(eq(repositorySyncRun.retryOf, first.id));
        return run?.finishedAt ? run : null;
      }, 20_000);
      assert.ok(done.startedAt! >= first.cooldownUntil!);
      assert.equal(done.counts?.npmDownloadPendingPackages, 0);
      assert.equal(done.counts?.npmDownload429, 0);
      assert.equal(done.requests, 2);
      assert.deepEqual(calls.slice(2), ["@batch/pkg-3", "@batch/pkg-7"]);
      const { snapshot } = await latestObservation();
      assert.deepEqual(plugins.filter(p => snapshot.plugins[p.id]?.downloads?.lastSuccessAt).map(p => p.mapping.npm.name),
        ["ordinary-check", "@batch/pkg-3", "@batch/pkg-7"]);

      assert.equal(snapshot.plugins[inserted.id], undefined);
      await db.update(catalogRelease).set({ inputPackage: { ...seed.pkg, editorial: [...seed.pkg.editorial, ...plugins] } })
        .where(eq(catalogRelease.id, fixtureRelease));

      // A delayed cron delivery can cover multiple missed slots. Each admission
      // must release just the next one and keep the previous successes fresh.
      const lastTick = new Date(+tick + 90 * 60_000);
      for (const i of [1, 2, 3]) {
        const offset = calls.length;
        assert.equal(await enqueueScheduled(restarted.boss, defaultCron, lastTick), i === 3);
        const [scheduled] = (await listRepositoryRuns()).items;
        const caughtUp = await getTerminal(scheduled.jobId);
        assert.equal(caughtUp.counts?.npmDownloadPendingPackages, 0);
        assert.deepEqual(calls.slice(offset), ["@batch/pkg-" + (i - 1), "@batch/pkg-" + (i + 3)]);
      }
    } finally {
      await stop();
      await db.update(catalogRelease).set({ inputPackage: seed.pkg }).where(eq(catalogRelease.id, fixtureRelease));
    }
  });

  await t.test("a run suspended overnight leaves today's schedule pending until it can be admitted", async () => {
    await stop();
    const occurrence = new Date("2030-12-06T03:00:00+08:00");
    const previous = new Date(+occurrence - 86400_000);
    await db.update(repositorySyncSchedule).set({ coveredThrough: previous, cron: customCron });
    const id = randomUUID();
    await db.insert(repositorySyncRun).values({ id, jobId: id, attempt: 1, trigger: "manual",
      status: "running", queuedAt: previous, startedAt: previous });
    const boss = createRepositoryBoss(false);
    assert.equal(await enqueueScheduled(boss, customCron, occurrence), false);
    assert.equal((await db.select().from(repositorySyncSchedule))[0].coveredThrough.getTime(), +previous);
    await db.update(repositorySyncRun).set({ status: "succeeded", finishedAt: occurrence }).where(eq(repositorySyncRun.id, id));
    assert.equal(await enqueueScheduled(boss, customCron, occurrence), true);
    assert.equal((await openRun(db))?.trigger, "scheduled");
  });

});
