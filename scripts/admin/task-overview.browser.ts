// Run against a managed preview with CATALOG_EDIT_MODE=db and REPOSITORY_SCHEDULER_ENABLED=1.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { closeAdminDatabase } from "../../src/server/admin/db";
import { createStaff, initializeFirstAdmin } from "../../src/server/admin/staff";
import { catalogDatabase, closeCatalogDatabase } from "../../src/server/catalog/db";
import { defaultCron } from "../../src/server/repository-sync/config";
import { repositorySyncRun, repositorySyncSchedule } from "../../src/server/repository-sync/schema";
import { startRepositoryWorker } from "../../src/server/repository-sync/worker";
import { assertTestEnvironment } from "../community/test-sessions";
import rawConfig from "../data/config.json";
import { configSchema } from "../data/schema";

async function accept() {
  const origin = assertTestEnvironment();
  assert.equal(process.env.DSH_TEST_DB_MANAGED, "1");
  assert.equal(process.env.CATALOG_EDIT_MODE, "db");
  assert.equal(process.env.REPOSITORY_SCHEDULER_ENABLED, "1");
  const { chromium } = await import(pathToFileURL(process.env.DSH_PLAYWRIGHT_MODULE!).href);
  const browser = await chromium.launch({ channel: "chrome" });
  const workerOptions = { cron: defaultCron, scheduled: false, config: configSchema.parse(rawConfig) };
  let worker: Awaited<ReturnType<typeof startRepositoryWorker>> | undefined;
  try {
    const admin = { username: "overview-admin", password: randomUUID(), displayName: "管理员", role: "admin" as const };
    const editor = { username: "overview-editor", password: randomUUID(), displayName: "编辑", role: "editor" as const };
    assert.ok((await initializeFirstAdmin(admin)).ok);
    assert.ok((await createStaff(editor)).ok);
    const api = origin + "/admin/api/tasks/repository-sync";
    const login = async (account: typeof admin | typeof editor) => {
      const context = await browser.newContext();
      assert.equal((await context.request.get(api)).status(), 401);
      const response = await context.request.post(origin + "/admin/api/auth/login", {
        headers: { origin }, data: { username: account.username, password: account.password },
      });
      assert.equal(response.status(), 200);
      return context;
    };
    const [adminSession, editorSession] = await Promise.all([login(admin), login(editor)]);
    assert.equal((await editorSession.request.post(api, { headers: { origin, "idempotency-key": randomUUID() }, data: {} })).status(), 403);

    assert.equal((await editorSession.request.post(api, { headers: { origin, "idempotency-key": randomUUID() }, data: { action: "start-worker" } })).status(), 403);

    // Initialize the real queue, then leave work queued until both viewers have seen it.
    worker = await startRepositoryWorker(workerOptions);
    await worker.stop();
    worker = undefined;
    const db = catalogDatabase();
    const past = Date.now() - 60_000;
    await db.update(repositorySyncSchedule).set({ heartbeatAt: new Date(past) });
    await db.insert(repositorySyncRun).values(Array.from({ length: 22 }, (_, i) => ({
      jobId: randomUUID(), status: "skipped" as const, trigger: "scheduled" as const, attempt: 1,
      queuedAt: new Date(past - i), finishedAt: new Date(past - i),
    })));

    const actor = await adminSession.newPage();
    const observer = await editorSession.newPage();
    const archived = await adminSession.newPage();
    const errors: string[] = [];
    for (const page of [actor, observer, archived]) page.on("pageerror", (e: Error) => errors.push(e.message));
    const path = origin + "/admin/tasks";
    const rows = ".admin-task-history li";
    await archived.goto(path + "?status=skipped");
    await archived.getByRole("link", { name: "下一页" }).click();
    await archived.waitForURL((url: URL) => url.searchParams.has("cursor"));
    const archivedUrl = archived.url();
    const archivedIds = await archived.locator(rows + " a").evaluateAll((links: HTMLAnchorElement[]) => links.map(a => a.href));
    assert.equal(archivedIds.length, 2);

    let reads = 0;
    observer.on("request", (request: { url(): string }) => {
      if (request.url().split("?")[0] === api) reads++;
    });
    await observer.goto(path + "?status=queued");
    await observer.getByText("没有符合状态的记录").waitFor();
    await observer.getByText("离线", { exact: true }).waitFor();
    assert.equal(await observer.getByRole("button", { name: "立即执行" }).count(), 0);
    await actor.goto(path);
    await actor.getByRole("button", { name: "启动 Worker" }).waitFor();
    assert.equal(await observer.getByRole("button", { name: "启动 Worker" }).count(), 0);
    await actor.getByRole("button", { name: "加入队列" }).click();
    await actor.waitForURL((url: URL) => /^\/admin\/tasks\/[a-f0-9-]+$/.test(url.pathname));
    const detail = actor.url();
    assert.equal(reads, 0, "SSR must supply the first overview without a duplicate read");

    // No focus event or reload. The idle timer discovers the admin's new job.
    await observer.locator(rows).getByText("排队中", { exact: true }).waitFor({ timeout: 40_000 });
    assert.equal(await observer.getByRole("link", { name: "查看排队任务" }).getAttribute("href"), new URL(detail).pathname);
    assert.equal(await observer.locator(rows).count(), 1);
    console.log("PASS editor observes the admin's queued job while staying on the filtered page");

    await observer.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    });
    const hiddenReads = reads;
    await delay(5500);
    assert.equal(reads, hiddenReads, "active jobs must not poll in a hidden tab");
    const focused = observer.waitForResponse((r: { url(): string; status(): number }) => r.url() === api + "?status=queued" && r.status() === 200);
    await observer.evaluate(() => {
      Reflect.deleteProperty(document, "visibilityState");
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    });
    await focused;
    const controls = await adminSession.newPage();
    await controls.goto(path);
    await controls.getByText("任务已入队，等待 Worker 恢复后领取。").waitFor();
    await controls.getByRole("button", { name: "启动 Worker" }).click();
    await controls.getByText("在线", { exact: true }).waitFor();
    assert.equal((await db.select().from(repositorySyncRun)).length, 23, "recover the existing job exactly once");
    const repeat = await adminSession.request.post(api, {
      headers: { origin, "idempotency-key": randomUUID() }, data: { action: "start-worker" },
    });
    assert.equal(repeat.status(), 200);
    assert.equal((await repeat.json()).started, false);
    await observer.getByText("没有符合状态的记录").waitFor({ timeout: 15_000 });
    await observer.getByText("在线", { exact: true }).waitFor();
    await observer.getByRole("link", { name: /^跳过，/ }).waitFor();
    assert.equal(await observer.getByRole("link", { name: "查看排队任务" }).count(), 0);
    assert.equal(await observer.getByRole("button", { name: "立即执行" }).count(), 0);
    assert.equal(observer.url(), path + "?status=queued");
    await actor.getByText(/尚未建立有效的发布基线/).waitFor();
    await actor.getByRole("link", { name: "返回任务" }).click();
    await actor.getByRole("button", { name: "立即执行" }).waitFor();
    await actor.locator(rows).first().locator('a[href="' + new URL(detail).pathname + '"]').waitFor();
    console.log("PASS real worker completes the job, heartbeat and both lists update; admin can enqueue again");

    const refreshed = archived.waitForResponse((r: { url(): string; status(): number }) =>
      r.url() === api + new URL(archivedUrl).search && r.status() === 200);
    await archived.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
    await refreshed;
    await archived.getByRole("link", { name: /^跳过，/ }).and(archived.locator('a[href="' + new URL(detail).pathname + '"]')).waitFor();
    assert.equal(archived.url(), archivedUrl);
    assert.deepEqual(await archived.locator(rows + " a").evaluateAll((links: HTMLAnchorElement[]) => links.map(a => a.href)), archivedIds);
    console.log("PASS refresh preserves the filtered second page and its two original records");

    await archived.route(api + "**", (route: { fulfill(options: { status: number; json: unknown }): Promise<void> }) =>
      route.fulfill({ status: 503, json: { error: "UNAVAILABLE" } }), { times: 1 });
    await archived.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
    await archived.getByRole("alert").filter({ hasText: "任务状态刷新失败" }).waitFor();
    assert.equal(await archived.locator(rows).count(), 2);
    const retry = archived.getByRole("button", { name: "重试" });
    await retry.click();
    await retry.waitFor({ state: "detached" });
    assert.equal(archived.url(), archivedUrl);
    console.log("PASS a transient read failure keeps the history and retries the same page");

    await editorSession.clearCookies();
    await observer.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
    await observer.getByText("无法读取任务", { exact: true }).waitFor();
    assert.equal(await observer.getByRole("heading", { name: "执行历史" }).count(), 0);
    assert.deepEqual(errors, []);
    console.log("PASS expired session hides cached data; no browser exceptions");
  } finally {
    await worker?.stop();
    await browser.close();
    await Promise.all([closeCatalogDatabase(), closeAdminDatabase()]);
  }
}

accept().catch(error => { console.error(error); process.exitCode = 1; });
