// DSH_PLAYWRIGHT_MODULE=<playwright entry> npm run test:db -- --preview -- node --import tsx scripts/community/discussion-pagination.browser.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { eq } from "drizzle-orm";
import { closeDatabase, database } from "../../src/server/community/db";
import { comments, ratings } from "../../src/server/community/schema";
import { assertTestEnvironment, makeTestUser, testSessions } from "./test-sessions";

async function accept() {
  assert.equal(process.env.DSH_TEST_DB_MANAGED, "1");
  const origin = assertTestEnvironment();
  const { chromium } = await import(pathToFileURL(process.env.DSH_PLAYWRIGHT_MODULE!).href);
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const auth = await testSessions();
    const viewer = await makeTestUser(auth, "讨论分页验收");
    const other = await makeTestUser(auth, "通知发送者");
    const db = database();
    const pluginId = "featherhunter-dsh-prompt";
    const base = Date.now() - 100_000;
    const row = (n: number) => ({
      id: randomUUID(), pluginId, userId: viewer.user.id, status: "visible" as const, body: "验收评论 " + n,
      createdAt: new Date(base + n * 1000), submissionKey: randomUUID(), submissionHash: "a".repeat(64),
    });
    const roots = Array.from({ length: 45 }, (_, index) => row(index));
    const root = roots[2];
    const replies = Array.from({ length: 27 }, (_, index) => ({
      ...row(50 + index), body: "验收回复 " + index, rootId: root.id, replyToId: root.id,
      userId: index === 25 ? other.user.id : viewer.user.id,
    }));
    await db.insert(comments).values(roots);
    await db.insert(comments).values(replies);

    const context = await browser.newContext({ viewport: { width: 980, height: 800 }, reducedMotion: "reduce" });
    const cookie = viewer.login.headers.get("cookie")!.split(";")[0];
    const split = cookie.indexOf("=");
    await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: origin }]);
    const page = await context.newPage();
    const errors: string[] = [];
    let pageReads = 0;
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("request", (request: { url(): string }) => {
      if (/\/(community|replies)(?:\?|$)/.test(new URL(request.url()).pathname)) pageReads++;
    });
    await page.goto(origin + "/plugins/" + pluginId);
    const articles = page.locator(".comment-thread");
    const more = page.getByRole("button", { name: "加载更多评论" });
    const item = (id: string) => page.locator("#comment-" + id);
    const thread = articles.filter({ has: item(root.id) });
    await more.click();
    await more.click();
    await item(root.id).waitFor();
    assert.equal(await articles.count(), 45);
    for (const index of [12, 22]) {
      await thread.getByRole("button", { name: /更多回复/ }).click();
      await item(replies[index].id).waitFor();
    }

    const reviews = page.getByRole("region", { name: "社区评分" });
    const four = reviews.getByRole("button", { name: "4 星", exact: true });
    await four.scrollIntoViewIfNeeded();
    const ratingTop = await reviews.evaluate((el: HTMLElement) => el.getBoundingClientRect().top);
    const beforeRating = pageReads;
    await four.click();
    await reviews.getByText("我的评分（4 星）", { exact: true }).waitFor();
    assert.equal(pageReads, beforeRating);
    assert.equal(await articles.count(), 45);
    assert.equal(await thread.locator(".comment-replies article").count(), 23);
    assert.ok(Math.abs(await reviews.evaluate((el: HTMLElement) => el.getBoundingClientRect().top) - ratingTop) < 4);
    assert.equal((await db.select().from(ratings).where(eq(ratings.userId, viewer.user.id)))[0].value, 4);
    console.log("PASS rating saved at the same viewport position; all three comment pages and 23 replies retained");

    async function deleteAndCheckPosition(id: string) {
      const deleted = item(id);
      await deleted.getByRole("button", { name: "删除", exact: true }).click();
      const confirm = deleted.getByRole("button", { name: "确认删除" });
      await confirm.scrollIntoViewIfNeeded();
      const anchor = await page.evaluate((except: string) => {
        const nodes = Array.from(document.querySelectorAll<HTMLElement>("#comments [id^='comment-']"));
        const el = nodes.find(node => node.id !== except && node.getBoundingClientRect().top >= 0 && node.getBoundingClientRect().top < innerHeight);
        if (!el) throw new Error("Missing neighboring visible comment");
        return { id: el.id, top: el.getBoundingClientRect().top };
      }, "comment-" + id);
      await confirm.click();
      await deleted.waitFor({ state: "detached" });
      await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>(".comment-replies button:disabled"));
      const after = await page.locator("#" + anchor.id).evaluate((el: HTMLElement) => el.getBoundingClientRect().top);
      assert.ok(Math.abs(after - anchor.top) < 4, `Neighbor moved from ${anchor.top} to ${after}`);
    }
    await deleteAndCheckPosition(replies[17].id);
    assert.equal(await articles.count(), 45);
    assert.equal(await thread.locator(".comment-replies article").count(), 23);
    assert.equal((await db.select().from(comments).where(eq(comments.id, replies[17].id)))[0].status, "deleted");
    await thread.getByRole("button", { name: /更多回复/ }).click();
    await item(replies[26].id).waitFor();
    assert.equal(await thread.locator(".comment-replies article").count(), 26);

    await deleteAndCheckPosition(roots[3].id);
    assert.equal(await articles.count(), 44);
    assert.equal(await thread.locator(".comment-replies article").count(), 26);
    console.log("PASS deleting a reply or a root keeps expanded pages, scroll anchor and the next reply cursor");

    await page.goto(origin + "/account?tab=notifications");
    const target = replies[25];
    const notice = page.locator(".notification-row").filter({ hasText: target.body });
    await notice.getByRole("link").click();
    await page.waitForFunction((id: string) => {
      const el = document.getElementById("comment-" + id);
      const box = el?.getBoundingClientRect();
      return el && el === document.activeElement && box && box.bottom > 0 && box.top < innerHeight;
    }, target.id);
    assert.equal(new URL(page.url()).searchParams.get("discussion"), target.id);
    assert.equal(await item(target.id).count(), 1);
    assert.equal(await articles.count(), 21);
    for (const index of [12, 23]) {
      await thread.getByRole("button", { name: /更多回复/ }).click();
      await item(replies[index].id).waitFor();
    }
    const replyRows = thread.locator(".comment-replies article");
    const expandedIds = () => replyRows.evaluateAll((rows: HTMLElement[]) => rows.map(row => row.id));
    const beforeFocus = await expandedIds();
    assert.ok(beforeFocus.length > 20);
    const anchor = item(replies[12].id);
    await anchor.scrollIntoViewIfNeeded();
    const anchorTop = () => anchor.evaluate((el: HTMLElement) => el.getBoundingClientRect().top);
    const top = await anchorTop();
    const discussionUrl = "**/api/comments/" + target.id + "/discussion";
    const releaseFocus = Promise.withResolvers<void>();
    await page.route(discussionUrl, async (route: { continue(): Promise<void> }) => {
      await releaseFocus.promise;
      await route.continue();
    }, { times: 1 });
    const request = page.waitForRequest(discussionUrl);
    const response = page.waitForResponse(discussionUrl);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
    await request;
    try {
      await item(target.id).waitFor({ state: "hidden" });
      assert.deepEqual(await expandedIds(), beforeFocus);
      assert.ok(Math.abs(await anchorTop() - top) < 4);
    } finally {
      releaseFocus.resolve();
    }
    assert.equal((await response).status(), 200);
    await item(target.id).waitFor({ state: "visible" });
    assert.deepEqual(await expandedIds(), beforeFocus);
    assert.ok(Math.abs(await anchorTop() - top) < 4);
    console.log("PASS returning to a notification thread retains expanded replies and the reading position");
    await db.update(comments).set({ status: "hidden" }).where(eq(comments.id, target.id));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
    await page.getByText("这条评论已不可用。").waitFor();
    assert.equal(await page.getByText(target.body,{exact:true}).count(),0);
    assert.deepEqual(errors, []);
    console.log("PASS a previously located reply disappears after moderation and focus");
    console.log("PASS actual notification focuses the off-page reply in its thread without expanding three pages");
  } finally {
    await browser.close();
    await closeDatabase();
  }
}

accept().catch(error => { console.error(error); process.exitCode = 1; });
