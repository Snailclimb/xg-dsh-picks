// Managed file-mode preview only. Use a fresh context per staff account.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { eq, sql } from "drizzle-orm";
import { closeAdminDatabase } from "../../src/server/admin/db";
import { adminAuditLog } from "../../src/server/admin/schema";
import { createStaff, initializeFirstAdmin } from "../../src/server/admin/staff";
import { closeDatabase, database } from "../../src/server/community/db";
import { comments, feedback, reports, user } from "../../src/server/community/schema";
import { assertTestEnvironment, makeTestUser, testSessions } from "../community/test-sessions";

async function accept() {
  const origin = assertTestEnvironment();
  assert.equal(process.env.DSH_TEST_DB_MANAGED, "1");
  assert.equal(process.env.CATALOG_EDIT_MODE, "file");
  const { chromium } = await import(pathToFileURL(process.env.DSH_PLAYWRIGHT_MODULE!).href);
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const pages = [];
    for (const role of ["admin", "editor"] as const) {
      const data = { username: "review-" + role, password: randomUUID() };
      assert.ok((await (role === "admin" ? initializeFirstAdmin : createStaff)({ ...data, displayName: role, role })).ok);
      const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, colorScheme: "dark" });
      const response = await context.request.post(origin + "/admin/api/auth/login", { headers: { origin }, data });
      assert.equal(response.status(), 200);
      pages.push(await context.newPage());
    }
    const [admin, editor] = pages;
    const auth = await testSessions();
    const actor = await makeTestUser(auth, "审核样本");
    const reporter = await makeTestUser(auth, "举报人");
    const db = database();
    const requestId = randomUUID();
    await db.update(user).set({ approvedNickname: "原昵称", requestedNickname: "官方客服", nicknameRequestId: requestId })
      .where(eq(user.id, actor.user.id));
    const base = { userId: actor.user.id, submissionHash: "a".repeat(64) };
    const pluginId = "featherhunter-dsh-prompt";
    const [comment, pending] = await db.insert(comments).values([
      { ...base, pluginId, status: "visible", body: "待核对的评论", submissionKey: randomUUID() },
      { ...base, pluginId, status: "pending", body: "官方管理员\n" + "a".repeat(600), submissionKey: randomUUID() },
    ]).returning();
    await db.insert(reports).values({ userId: reporter.user.id, commentId: comment.id, reason: "spam" });
    const [support, correction] = await db.insert(feedback).values([
      { ...base, kind: "support", input: { kind: "support", topic: "delete_account", issue: "不可预览的申请内容" }, submissionKey: randomUUID() },
      { ...base, pluginId, kind: "correction", input: { kind: "correction", pluginId, issue: "纠错", evidence: "x".repeat(800) },
        status: "resolved", publicReply: "原始回复", note: "原始回复", operator: "test", handledAt: new Date(), submissionKey: randomUUID() },
    ]).returning();

    const start = performance.now();
    await admin.goto(origin + "/admin");
    const todos = admin.locator(".admin-todos");
    await todos.waitFor();
    console.log("Overview with counts (ms)", Math.round(performance.now() - start));
    assert.deepEqual(await todos.locator("strong").allTextContents(), ["1", "1", "1", "1"]);
    assert.deepEqual(await todos.locator("a").evaluateAll((links: HTMLAnchorElement[]) => links.map(a => a.getAttribute("href"))),
      ["/admin/reports", "/admin/reports?tab=reports", "/admin/reports?tab=nicknames", "/admin/feedback"]);
    assert.equal(await admin.locator("html.dark, html[data-accent]").count(), 0);
    await admin.locator(".admin-account-menu summary").press("Enter");
    await admin.getByRole("button", { name: "退出后台" }).waitFor();
    await admin.keyboard.press("Escape");
    assert.equal(await admin.locator(".admin-account-menu[open]").count(), 0);
    await admin.locator(".admin-account-menu summary").click();
    await admin.locator("main h1").click();
    assert.equal(await admin.locator(".admin-account-menu[open]").count(), 0);
    assert.deepEqual(await admin.locator(".admin-nav .admin-count").allTextContents(), ["1", "3"]);

    const secret = "private-" + randomUUID();
    await db.insert(adminAuditLog).values({
      actorType: "system", action: "feedback.accept", result: "success",
      detail: { pluginId, kind: "correction", email: actor.user.email, token: secret, nested: { secret } },
    });
    for (const path of ["/admin/audit", "/admin/api/audit"]) {
      const response = await admin.request.get(origin + path + "?action=feedback.accept");
      const body = await response.text();
      assert.equal(response.status(), 200);
      assert.ok(body.includes(pluginId) && !body.includes(actor.user.email) && !body.includes(secret));
    }
    await admin.goto(origin + "/admin/audit?action=feedback.accept");
    await admin.getByText("查看详情").press("Enter");
    await admin.getByText(pluginId, { exact: true }).waitFor();
    console.log("PASS audit SSR, API and keyboard disclosure only expose allowed fields");
    await admin.goto(origin + "/admin/reports?tab=nicknames");
    assert.equal(await admin.getByRole("link", { name: "查看用户" }).getAttribute("href"), "/admin/users/site/" + actor.user.id);
    for (const route of ["/admin/reports", "/admin/reports?tab=nicknames", "/admin/reports?tab=reports", "/admin/feedback",
      "/admin/feedback/" + support.id, "/admin/api/reports", "/admin/api/reports?mode=pending", "/admin/api/feedback?kind=support"]) {
      const html = await (await editor.request.get(origin + route)).text();
      for (const secret of [actor.user.email, actor.user.id, "/admin/users/site/", reporter.user.id]) assert.ok(!html.includes(secret), route);
      if (route.includes("/feedback") && !route.endsWith(support.id)) assert.ok(!html.includes("不可预览的申请内容"));
    }
    console.log("PASS four direct links, light theme, account keyboard, role-specific SSR and support privacy");

    const mobile = { width: 390, height: 844 };
    await editor.setViewportSize(mobile);
    for (const route of ["/admin", "/admin/reports", "/admin/reports?tab=reports", "/admin/feedback", "/admin/feedback/" + support.id,
      "/admin/feedback/" + correction.id, "/admin/plugins", "/admin/updates", "/admin/reports?tab=nicknames"]) {
      await editor.goto(origin + route);
      await editor.locator("main h1").waitFor();
      assert.ok(await editor.evaluate(() => document.documentElement.scrollWidth <= innerWidth), route);
      assert.equal(await editor.locator("main [style]").count(), 0, route);
      if (route === "/admin/feedback") assert.ok(await editor.locator(".admin-feedback-wrap").evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth));
      if (route.endsWith(support.id)) assert.equal(await editor.locator('option[value="accept"]').count(), 0);
      if (route === "/admin/plugins") await editor.locator("#admin-plugin-grid .directory-row").first().waitFor();
    }
    await editor.getByText("命中昵称词库，请核对").waitFor();
    const next = randomUUID();
    await db.update(user).set({ nicknameRequestId: next, requestedNickname: "替换申请" }).where(eq(user.id, actor.user.id));
    const conflict = editor.waitForResponse("**/admin/api/nicknames/" + requestId);
    await editor.getByRole("button", { name: "拒绝" }).press("Enter");
    assert.equal((await conflict).status(), 409);
    await editor.getByText("替换申请", { exact: true }).waitFor();
    const approved = editor.waitForResponse("**/admin/api/nicknames/" + next);
    await editor.getByRole("button", { name: "通过并发布" }).press("Enter");
    assert.equal((await approved).status(), 200);
    await editor.getByText("暂无待审核昵称").waitFor();
    await editor.goto(origin + "/admin/reports");
    await db.update(comments).set({ revision: 2, body: "最新版本" }).where(eq(comments.id, pending.id));
    const stale = editor.waitForResponse("**/admin/api/reports/" + pending.id);
    await editor.getByRole("button", { name: "拒绝" }).press("Enter");
    assert.equal((await stale).status(), 409);
    await editor.getByText("最新版本", { exact: true }).waitFor();
    await editor.getByRole("button", { name: "通过并发布" }).press("Enter");
    await editor.getByText("暂无待审核评论").waitFor();
    console.log("PASS 390px layouts, request IDs and keyboard review, nickname and comment conflict recovery");

    await editor.goto(origin + "/admin/reports?tab=reports");
    const form = editor.locator(".admin-triage form");
    assert.equal(await form.getByLabel("处理结果").inputValue(), "");
    await form.getByLabel("处理结果").selectOption("hide");
    assert.equal(await form.evaluate((el: HTMLFormElement) => el.checkValidity()), false);
    await form.getByRole("button", { name: "广告引流" }).press("Enter");
    assert.equal(await form.getByLabel(/审核依据/).inputValue(), "广告引流");
    const decision = editor.waitForResponse("**/admin/api/reports/" + comment.id);
    await form.getByRole("button", { name: "保存处理结果" }).press("Enter");
    const saved = await decision;
    assert.match(saved.request().postDataJSON().groupVersion, /^1:[a-f0-9]{32}$/);
    assert.equal(saved.status(), 200);
    await editor.getByText("暂无举报").waitFor();
    await editor.locator('.admin-nav a[href="/admin/reports"] .admin-count').waitFor({ state: "detached" });
    await editor.goto(origin + "/admin/reports?recent=1");
    await editor.locator('option[value="restore"]').waitFor({ state: "attached" });
    assert.equal(await editor.locator('option[value="hide"], option[value="dismiss"]').count(), 0);
    const secondReporter = await makeTestUser(auth, "另一位举报人");
    await db.insert(reports).values({ userId: secondReporter.user.id, commentId: comment.id, reason: "other" });
    await editor.reload();
    await form.getByText("恢复只改变评论的可见性", { exact: false }).waitFor();
    await form.getByLabel("处理结果").selectOption("restore");
    await form.getByLabel(/审核依据/).fill("已复核原文，可以恢复展示");
    await form.getByRole("button", { name: "保存处理结果" }).click();
    await editor.getByText("公开中", { exact: true }).waitFor();
    await form.locator('option[value="dismiss"]').waitFor({ state: "attached" });
    assert.equal(await form.getByLabel("处理结果").inputValue(), "");
    assert.equal(await form.locator('option[value="restore"]').count(), 0);
    console.log("PASS sidebar hides zero after success, restore leaves new receipts pending");
    await editor.goto(origin + "/admin/feedback/" + correction.id);
    await editor.getByRole("heading", { name: "确认历史采纳" }).waitFor();
    await editor.getByLabel(/采纳依据/).fill("已核对文档第 2 节和修订记录");
    await editor.getByRole("button", { name: "保存处理结果" }).press("Enter");
    await editor.getByRole("heading", { name: "采纳记录" }).waitFor();
    await editor.getByText("原始回复", { exact: true }).waitFor();
    console.log("PASS explicit report action, mandatory reason, group version, restore-only state and historical acceptance");

    // Force a read failure only in this disposable database and restore even on assertion failure.
    await db.execute(sql`alter table community_report rename to unavailable_reports`);
    try {
      await admin.goto(origin + "/admin");
      await todos.getByText("暂不可用").first().waitFor();
      assert.equal(await admin.locator(".admin-nav .admin-count").count(), 0);
      await admin.getByRole("heading", { name: "系统运行健康度" }).waitFor();
    } finally {
      await db.execute(sql`alter table unavailable_reports rename to community_report`);
    }
    console.log("PASS counts degrade without blocking overview or sidebar");
  } finally {
    await browser.close();
    await Promise.all([closeDatabase(), closeAdminDatabase()]);
  }
}
accept().catch(error => { console.error(error); process.exitCode = 1; });
