// Managed preview with CATALOG_EDIT_MODE=db and PUBLIC_CATALOG_MODE=db.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { defaultCategories } from "../../src/data/category-ids";
import { closeAdminDatabase } from "../../src/server/admin/db";
import { createStaff, initializeFirstAdmin } from "../../src/server/admin/staff";
import { catalogDatabase, closeCatalogDatabase } from "../../src/server/catalog/db";
import { catalogCategoryRevision, catalogPlugin, catalogPluginRevision, catalogRelease, catalogReleaseState, type ReleaseInputPackage } from "../../src/server/catalog/schema";
import { dataVersion } from "../../src/server/preview-version";
import { assertTestEnvironment } from "../community/test-sessions";

async function accept() {
  const origin = assertTestEnvironment();
  assert.equal(process.env.DSH_TEST_DB_MANAGED, "1");
  assert.equal(process.env.CATALOG_EDIT_MODE, "db");
  assert.equal(process.env.PUBLIC_CATALOG_MODE, "db");
  const baseline = "rel-history-baseline";
  const pkg: ReleaseInputPackage = {
    schemaVersion: 1, baselineReleaseId: null, generatedAt: new Date().toISOString(), sourceCommit: "a".repeat(40),
    dataFingerprint: dataVersion([], [], []), editorial: [], reviews: [], groups: [], icons: { iconByPlugin: {}, authorLogos: {} },
    assets: {}, selected: { pluginRevisionIds: [], groupRevisionIds: [] }, affectedPluginIds: [],
    observation: { id: randomUUID(), snapshot: { schemaVersion: 1, plugins: {}, repositories: {} } },
  };
  const { chromium } = await import(pathToFileURL(process.env.DSH_PLAYWRIGHT_MODULE!).href);
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const db = catalogDatabase();
    await db.insert(catalogRelease).values({ id: baseline, status: "succeeded", sourceCommit: pkg.sourceCommit, dataFingerprint: pkg.dataFingerprint, inputPackage: pkg });
    await db.insert(catalogReleaseState).values({ activeReleaseId: baseline });
    await db.insert(catalogCategoryRevision).values({ state: "ready", definitions: [...defaultCategories] });
    const drafts = ["keep-draft", "omit-draft"];
    await db.insert(catalogPlugin).values(drafts.map(id => ({ id })));
    await db.insert(catalogPluginRevision).values(drafts.map(pluginId => ({ pluginId, state: "ready" as const, fields: { name: pluginId } })));

    const admin = { username: "history-admin", password: randomUUID(), role: "admin" as const, displayName: "发布管理员" };
    const editor = { username: "history-editor", password: randomUUID(), role: "editor" as const, displayName: "目录编辑" };
    assert.ok((await initializeFirstAdmin(admin)).ok);
    assert.ok((await createStaff(editor)).ok);
    const path = origin + "/admin/releases";
    const api = origin + "/admin/api/releases?view=history";
    const login = async (account: typeof admin | typeof editor) => {
      const context = await browser.newContext();
      assert.equal((await context.request.get(api)).status(), 401);
      const res = await context.request.post(origin + "/admin/api/auth/login", {
        headers: { origin }, data: { username: account.username, password: account.password },
      });
      assert.equal(res.status(), 200);
      return context;
    };
    const [first, second, readOnly] = await Promise.all([login(admin), login(admin), login(editor)]);
    const actor = await first.newPage();
    const observer = await second.newPage();
    const errors: string[] = [];
    for (const page of [actor, observer]) page.on("pageerror", (error: Error) => errors.push(error.message));
    const editorResult = await readOnly.request.get(api);
    assert.equal(editorResult.status(), 200);
    assert.equal((await editorResult.json()).items[0].active, true);
    const legacy = await readOnly.request.get(origin + "/admin/api/releases?limit=1");
    assert.deepEqual((await legacy.json()).items[0].affectedPluginIds, []);

    let reads = 0;
    observer.on("request", (req: { url(): string }) => { if (req.url() === api) reads++; });
    await observer.goto(path);
    const checkbox = (name: string) => observer.getByRole("checkbox", { name: new RegExp(name) });
    await checkbox("分类定义").uncheck();
    await checkbox("omit-draft").uncheck();
    await observer.getByRole("button", { name: "发布所选草稿" }).click();
    await observer.getByLabel("发布说明（可选）").fill("保留这次发布说明");
    await observer.getByRole("button", { name: "返回", exact: true }).click();
    assert.equal(reads, 0, "collapsed disclosure must not fetch history on hydration");
    const summary = observer.getByText("发布记录与回退", { exact: true });
    const refresh = () => observer.waitForResponse((r: { url(): string; status(): number }) => r.url() === api && r.status() === 200);
    await Promise.all([refresh(), summary.click()]);

    await actor.goto(path);
    await actor.getByText("发布记录与回退", { exact: true }).click();
    for (const id of drafts) await actor.getByRole("checkbox", { name: new RegExp(id) }).uncheck();
    await actor.getByRole("button", { name: "发布所选草稿" }).click();
    // Hold delivery of the second real HTTP request so the observer can see the frozen version.
    let resume!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    await actor.route("**/admin/api/releases/publish", async (route: { continue(): Promise<void> }) => { await gate; await route.continue(); });
    const frozen = actor.waitForResponse((r: { url(): string }) => r.url().endsWith("/api/releases/export"));
    await actor.getByRole("button", { name: "确认发布", exact: true }).click();
    const response = await frozen;
    assert.equal(response.status(), 201, await response.text());
    const { releaseId } = await response.json();
    const released = observer.locator("tbody tr").filter({ has: observer.locator("td:first-child code", { hasText: releaseId }) });
    const original = observer.locator("tbody tr").filter({ has: observer.locator("td:first-child code", { hasText: baseline }) });
    try {
      await released.getByText("frozen", { exact: true }).waitFor({ timeout: 40_000 });
    } finally {
      resume();
    }
    await actor.getByText("目录版本已发布。", { exact: true }).waitFor();
    await actor.locator("tr").filter({ hasText: releaseId }).getByText("活动", { exact: true }).waitFor();
    await released.getByText("活动", { exact: true }).waitFor({ timeout: 12_000 });
    await released.getByText("succeeded", { exact: true }).waitFor();
    await original.getByText("上一版", { exact: true }).waitFor();
    console.log("PASS second admin publishes; open history follows frozen to active and shows the previous version");

    await promisify(execFile)(process.execPath, ["--import", "tsx", "scripts/catalog/cli.ts", "rollback", "--as", admin.username, "--reason", "发布记录回归"]);
    await original.getByText("活动", { exact: true }).waitFor({ timeout: 40_000 });
    await released.getByText("上一版", { exact: true }).waitFor();
    assert.ok(await checkbox("keep-draft").isChecked());
    assert.equal(await checkbox("omit-draft").isChecked(), false);
    assert.equal(await checkbox("分类定义").isChecked(), false);
    await observer.getByRole("button", { name: "发布所选草稿" }).click();
    assert.equal(await observer.getByLabel("发布说明（可选）").inputValue(), "保留这次发布说明");
    await observer.getByRole("button", { name: "返回", exact: true }).click();
    console.log("PASS CLI rollback swaps both markers; polling preserves the open disclosure, chosen draft and note");

    await summary.click();
    const collapsedReads = reads;
    await observer.locator("details:not([open]) > summary").filter({ hasText: "发布记录与回退" }).waitFor();
    await assert.rejects(observer.waitForRequest(api, { timeout: 31_000 }), { name: "TimeoutError" });
    assert.equal(reads, collapsedReads);
    await Promise.all([refresh(), summary.click()]);
    await second.clearCookies();
    await observer.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
    await observer.getByRole("alert").filter({ hasText: "请重新登录" }).waitFor();
    assert.equal(await observer.locator("details tbody tr").count(), 0);
    assert.deepEqual(errors, []);
    console.log("PASS collapsed history stays idle, reopens fresh, and hides cached rows after session expiry");
  } finally {
    await browser.close();
    await Promise.all([closeAdminDatabase(), closeCatalogDatabase()]);
  }
}

accept().catch(error => { console.error(error); process.exitCode = 1; });
