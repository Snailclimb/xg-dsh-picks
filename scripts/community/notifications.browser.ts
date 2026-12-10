// DSH_PLAYWRIGHT_MODULE=<playwright entry> npm run test:db -- --preview -- node --import tsx scripts/community/notifications.browser.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { closeDatabase, database } from "../../src/server/community/db";
import { comments, pluginUpdates, updateDeliveries } from "../../src/server/community/schema";
import { assertTestEnvironment, makeTestUser, testSessions } from "./test-sessions";

async function accept() {
  assert.equal(process.env.DSH_TEST_DB_MANAGED, "1");
  const origin = assertTestEnvironment();
  const { chromium } = await import(pathToFileURL(process.env.DSH_PLAYWRIGHT_MODULE!).href);
  const auth = await testSessions();
  const browser = await chromium.launch({ channel: "chrome" });
  const users: string[] = [];
  try {
    const viewer = await makeTestUser(auth, "收件人");
    users.push(viewer.user.id);
    const sender = await makeTestUser(auth, "回复者");
    users.push(sender.user.id);
    const pluginId = "featherhunter-dsh-prompt";
    const start = Date.now() - 60_000;
    function comment(n: number, userId: string) {
      return { id: randomUUID(), pluginId, userId, status: "visible" as const, body: "消息验收 " + n, createdAt: new Date(start + n * 1000),
        submissionKey: randomUUID(), submissionHash: "a".repeat(64) };
    }
    const root = comment(0, viewer.user.id);
    const reply = (n: number) => ({ ...comment(n, sender.user.id), rootId: root.id, replyToId: root.id });
    const replies = Array.from({ length: 42 }, (_, i) => reply(i + 1));
    await database().insert(comments).values(root);
    await database().insert(comments).values(replies);
    const context = await browser.newContext({ reducedMotion: "reduce" });
    const cookie = viewer.login.headers.get("cookie")!.split(";")[0];
    const split = cookie.indexOf("=");
    await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: origin }]);
    const page = await context.newPage();
    const other = await context.newPage();
    const endpoint = "/api/account/notifications";
    const reads: string[] = [];
    const errors: string[] = [];
    for (const tab of [page, other]) tab.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("request", (r: { url(): string; method(): string }) => {
      const url = new URL(r.url());
      if (url.pathname === endpoint && r.method() === "GET") reads.push(url.search);
    });
    const url = origin + "/account?tab=notifications";
    await page.goto(url);
    const inbox = page.getByRole("region", { name: "消息中心" });
    const rows = inbox.getByRole("article");
    const bodies = inbox.locator(".notification-body");
    const more = inbox.getByRole("button", { name: "加载更多" });
    const bell = (n: number) => "消息，" + n + " 条未读";
    await page.getByRole("link", { name: bell(42), exact: true }).waitFor();
    await rows.nth(19).waitFor();
    assert.deepEqual(reads, [""]);
    await more.click();
    await rows.nth(39).waitFor();
    assert.equal(reads.length, 2);
    assert.ok(reads[1].includes("cursor="));
    const older = replies[2];
    await rows.filter({ has: page.getByText(older.body, { exact: true }) }).getByRole("link").click();
    await page.locator("#comment-" + older.id).waitFor();
    await page.goBack();
    await rows.nth(39).waitFor();
    assert.equal(reads.length, 2);
    console.log("PASS header and inbox share one first page; second page survives opening a reply and returning");

    await other.goto(url);
    await other.getByRole("link", { name: bell(42), exact: true }).waitFor();
    const beforeRead = reads.length;
    await rows.first().getByRole("button", { name: "标为已读", exact: true }).click();
    await other.getByRole("link", { name: bell(41), exact: true }).waitFor();
    assert.equal(await other.locator(".notification-row").first().getAttribute("data-unread"), "false");
    await inbox.getByRole("button", { name: "将本页标为已读" }).click();
    for (const tab of [page, other]) {
      await tab.getByRole("link", { name: bell(2), exact: true }).waitFor();
      await tab.getByRole("heading", { name: /消息中心 2 条未读/ }).waitFor();
      assert.equal(await tab.locator('.notification-row[data-unread="true"]').count(), 0);
    }
    assert.deepEqual(reads.slice(beforeRead), ["", ""]);
    console.log("PASS single and bulk reads update both tabs and leave the two unopened messages unread");

    await database().insert(comments).values(reply(43));
    await inbox.getByRole("button", { name: "刷新" }).click();
    await inbox.getByText("消息验收 4", { exact: true }).waitFor();
    await page.getByRole("link", { name: bell(3), exact: true }).waitFor();
    const expected = Array.from({ length: 43 }, (_, i) => "消息验收 " + (43 - i));
    await page.waitForFunction((body: string) => document.querySelectorAll(".notification-body")[39]?.textContent === body, expected[39]);
    assert.deepEqual(await bodies.allTextContents(), expected.slice(0, 40));
    await page.route("**/api/account/notifications?cursor=*", (route: { abort(): Promise<void> }) => route.abort(), { times: 1 });
    await more.click();
    await inbox.getByRole("alert").waitFor();
    assert.deepEqual(await bodies.allTextContents(), expected.slice(0, 40));
    const failedCursor = reads.at(-1);
    await inbox.getByRole("button", { name: "重试" }).click();
    await rows.nth(42).waitFor();
    assert.equal(reads.at(-1), failedCursor);
    assert.deepEqual(await bodies.allTextContents(), expected);
    assert.equal(await inbox.locator('.notification-row[data-unread="true"]').count(), 3);
    console.log("PASS refresh follows shifted cursors at the same depth; retry resumes the failed page with no gaps or duplicates");
    await inbox.getByRole("button", { name: "插件更新 0" }).click();
    await inbox.getByText("暂无插件更新消息").waitFor();
    await inbox.getByRole("button", { name: "社区互动 43" }).click();
    await rows.nth(19).waitFor();
    assert.equal(await rows.count(), 20);
    await more.click();
    await rows.nth(39).waitFor();
    await inbox.getByRole("button", { name: "全部 43" }).click();
    await rows.nth(42).waitFor();
    console.log("PASS filters count the entire inbox, paginate independently and restore the all tab");

    const sourceUrl = "https://example.test/updates";
    const announcement = "公告内容。".repeat(80) + "请重启插件以完成升级。";
    const updates = [
      { id: "announcement:" + randomUUID(), pluginId, kind: "announcement" as const, title: "站内更新公告", body: announcement },
      {
        id: "github:" + randomUUID(),
        pluginId,
        kind: "github_release" as const,
        title: "GitHub Release · 上游发布说明 1.0",
        body: "**zh-Hans** - 启动更快 - 修复闪退 **zh-Hant** - 啟動更快 **en** - Faster startup",
        sourceUrl,
      },
    ];
    await database().insert(pluginUpdates).values(updates);
    await database().insert(updateDeliveries).values(updates.map(update => ({ userId: viewer.user.id, updateId: update.id })));
    await inbox.getByRole("button", { name: "刷新" }).click();
    await inbox.getByRole("button", { name: "插件更新 2" }).click();
    await inbox.getByRole("heading", { name: "站内更新公告", exact: true }).waitFor();
    await inbox.getByText(announcement, { exact: true }).waitFor();
    await inbox.getByRole("heading", { name: "上游发布说明 1.0", exact: true }).waitFor();
    await inbox.getByText("启动更快", { exact: true }).waitFor();
    assert.equal(await inbox.getByText(/zh-Hans|zh-Hant|Faster startup/).count(), 0);
    const source = inbox.getByRole("link", { name: "查看更新来源" });
    assert.equal(await source.getAttribute("href"), sourceUrl);
    assert.equal(await inbox.getByRole("link").count(), 1);
    assert.equal(await inbox.locator('a[href^="/updates/"]').count(), 0);
    console.log("PASS updates keep full announcements, format multilingual releases cleanly and keep upstream links without public detail links");

    await other.getByLabel("账户菜单").click();
    await other.getByRole("button", { name: "退出登录" }).click();
    await inbox.waitFor({ state: "detached" });
    for (const tab of [page, other]) {
      assert.equal(await tab.locator(".notification-row, .notification-link").count(), 0);
    }
    assert.deepEqual(errors, []);
    console.log("PASS signing out removes private rows and the badge from both tabs");
  } finally {
    await browser.close();
    for (const id of users.reverse()) await auth.deleteUser(id);
    await closeDatabase();
  }
}

accept().catch(error => { console.error(error); process.exitCode = 1; });
