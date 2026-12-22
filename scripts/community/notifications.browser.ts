// DSH_PLAYWRIGHT_MODULE=<playwright entry> npm run test:db -- --preview -- node --import tsx scripts/community/notifications.browser.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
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
  const pluginId = "featherhunter-dsh-prompt";
  const updates = (["version", "github_release", "announcement"] as const).map(kind => ({
    id: kind + ":" + randomUUID(), kind, pluginId, title: "旧版更新记录", body: "不应出现在消息中心",
  }));
  try {
    const viewer = await makeTestUser(auth, "收件人");
    users.push(viewer.user.id);
    const sender = await makeTestUser(auth, "回复者");
    users.push(sender.user.id);
    const start = Date.now() - 60_000;
    function comment(n: number, userId: string) {
      return { id: randomUUID(), pluginId, userId, status: "visible" as const, body: "消息验收 " + n, createdAt: new Date(start + n * 1000),
        submissionKey: randomUUID(), submissionHash: "a".repeat(64) };
    }
    const root = comment(0, viewer.user.id);
    const reply = (n: number) => ({ ...comment(n, sender.user.id), rootId: root.id, replyToId: root.id });
    const replies = Array.from({ length: 42 }, (_, i) => reply(i + 1));
    await database().insert(comments).values(root);
    await database().insert(pluginUpdates).values(updates);
    await database().insert(updateDeliveries).values(updates.map(update => ({ userId: viewer.user.id, updateId: update.id })));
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
    await page.goto(url + "&group=updates");
    const inbox = page.getByRole("region", { name: "消息中心" });
    const rows = inbox.getByRole("article");
    const bodies = inbox.locator(".notification-body");
    const more = inbox.getByRole("button", { name: "加载更多" });
    const bell = (n: number) => "消息，" + n + " 条未读";
    await inbox.getByText("暂无社区互动").waitFor();
    await page.getByLabel("消息", { exact: true }).waitFor();
    assert.equal(await inbox.getByRole("group", { name: "消息类别" }).count(), 0);
    assert.equal(await inbox.getByText(/插件更新|旧版更新记录|查看更新来源/).count(), 0);
    assert.equal(await rows.count(), 0);
    assert.deepEqual(reads, [""]);
    console.log("PASS old update URLs show the empty community inbox without filters, releases or unread badges");

    await database().insert(comments).values(replies);
    reads.length = 0;
    await page.goto(url);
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

    await inbox.getByRole("button", { name: "将本页标为已读" }).click();
    await page.getByLabel("消息", { exact: true }).waitFor();
    await page.reload();
    await rows.nth(19).waitFor();
    await page.getByLabel("消息", { exact: true }).waitFor();
    assert.equal(await inbox.locator(".notification-dot, .notification-unread-count").count(), 0);
    assert.deepEqual(await bodies.allTextContents(), expected.slice(0, 20));
    console.log("PASS with only unseen updates left, reloading shows no unread badge or releases");

    await database().insert(comments).values({ ...reply(44), body: "这是一段较长的回复。".repeat(15) });
    await page.setViewportSize({ width: 390, height: 844 });
    await inbox.getByRole("button", { name: "刷新" }).click();
    await page.getByRole("link", { name: bell(1), exact: true }).waitFor();
    assert.ok(await bodies.first().evaluate((el: HTMLElement) => {
      const line = parseFloat(getComputedStyle(el).lineHeight);
      return el.clientHeight <= Math.ceil(2 * line) && el.scrollHeight > el.clientHeight;
    }));
    await rows.first().getByRole("link", { name: "查看讨论" }).waitFor();
    console.log("PASS long replies on mobile keep a two-line preview and discussion link");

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
    await database().delete(pluginUpdates).where(inArray(pluginUpdates.id, updates.map(update => update.id)));
    await closeDatabase();
  }
}

accept().catch(error => { console.error(error); process.exitCode = 1; });
