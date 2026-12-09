// DSH_PLAYWRIGHT_MODULE=<playwright entry> npm run test:db -- --preview -- node --import tsx scripts/community/account-activity.browser.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { closeCatalogDatabase } from "../../src/server/catalog/db";
import { readPublicCatalog } from "../../src/server/catalog/public-runtime";
import { database, closeDatabase } from "../../src/server/community/db";
import { comments, ratings } from "../../src/server/community/schema";
import { assertTestEnvironment, makeTestUser, testSessions } from "./test-sessions";

async function accept() {
  assert.equal(process.env.DSH_TEST_DB_MANAGED, "1");
  const origin = assertTestEnvironment();
  const auth = await testSessions();
  const viewer = await makeTestUser(auth, "个人记录验收");
  const { chromium } = await import(pathToFileURL(process.env.DSH_PLAYWRIGHT_MODULE!).href);
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const context = await browser.newContext({ reducedMotion: "reduce" });
    const cookie = viewer.login.headers.get("cookie")!.split(";")[0];
    const split = cookie.indexOf("=");
    await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: origin }]);
    const page = await context.newPage();
    const detail = await context.newPage();
    const userId = viewer.user.id;
    const plugins = (await readPublicCatalog()).publicPlugins.slice(0, 22);
    assert.equal(plugins.length, 22, "Pagination fixture requires at least 22 public plugins");
    const plugin = plugins[0];
    const start = Date.now() - 100_000;
    const records = Array.from({ length: 42 }, (_, i) => ({
      id: randomUUID(), pluginId: plugin.id, userId, status: "visible" as const, body: "历史评论 " + (i + 1),
      createdAt: new Date(start + i * 1000), submissionKey: randomUUID(), submissionHash: "a".repeat(64),
    }));
    await database().insert(comments).values(records);
    await database().insert(ratings).values(plugins.map((p, i) => ({
      pluginId: p.id, userId, value: 2, updatedAt: new Date(start + i * 1000),
    })));
    const reads: string[] = [];
    const errors: string[] = [];
    for (const tab of [page, detail]) tab.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("request", (request: { url(): string }) => {
      const url = new URL(request.url());
      if (url.pathname === "/api/account/activity") reads.push(url.search);
    });
    await page.goto(origin + "/account?tab=comments");
    const navigation = page.getByRole("navigation", { name: "个人中心" });
    const history = page.getByRole("region", { name: "我的评论" });
    const scores = page.getByRole("region", { name: "我的评分" });
    const items = history.getByRole("article");
    const cards = scores.getByRole("article");
    const more = history.getByRole("button", { name: "加载更多" });
    await more.click();
    await items.nth(39).waitFor();
    const target = records[2];
    await items.filter({ has: page.getByText(target.body, { exact: true }) }).getByRole("link").click();
    await page.locator("#comment-" + target.id).waitFor();
    await page.goBack();
    await items.nth(39).waitFor();
    assert.equal(reads.length, 2);

    await navigation.getByRole("link", { name: "我的评分" }).click();
    await scores.getByRole("button", { name: "加载更多" }).click();
    await cards.nth(21).waitFor();
    await navigation.getByRole("link", { name: "我的评论" }).click();
    await items.nth(39).waitFor();
    assert.equal(reads.length, 4);
    await page.route("**/api/account/activity?tab=comments&cursor=*", (route: { abort(): Promise<void> }) => route.abort(), { times: 1 });
    await more.click();
    await history.getByRole("alert").waitFor();
    assert.equal(await items.count(), 40);
    const failedCursor = reads.at(-1);
    await history.getByRole("button", { name: "重试" }).click();
    await items.nth(41).waitFor();
    assert.equal(reads.at(-1), failedCursor);
    assert.deepEqual(await history.locator(".account-comment-text").allTextContents(), records.map(r => r.body).reverse());
    console.log("PASS both histories retain two pages across navigation, and retry requests just the failed cursor");

    await detail.goto(origin + "/plugins/" + plugin.id + "?discussion=" + target.id + "#comments");
    const located = detail.locator("#comment-" + target.id);
    await located.getByRole("button", { name: "删除", exact: true }).click();
    await located.getByRole("button", { name: "确认删除" }).click();
    await history.getByText("评论已删除", { exact: true }).waitFor();
    assert.equal(await history.getByText(target.body, { exact: true }).count(), 0);
    assert.equal(await items.count(), 42);
    await detail.getByLabel("评论正文", { exact: true }).fill("刚提交的历史验收评论");
    await detail.getByRole("button", { name: "发表评论" }).click();
    await items.first().getByText("待审核", { exact: true }).waitFor();
    assert.equal(await history.getByText("刚提交的历史验收评论").count(), 0);
    assert.equal(await items.count(), 43);
    assert.equal(reads.filter(url => url.includes("tab=ratings")).length, 2);
    console.log("PASS deleting and posting comments updates all expanded pages in the other tab, including moderation status");

    await navigation.getByRole("link", { name: "我的评分" }).click();
    await cards.nth(21).waitFor();
    const commentReads = reads.filter(url => url.includes("tab=comments")).length;
    const reviews = detail.getByRole("region", { name: "社区评分" });
    await reviews.getByRole("button", { name: "5 星", exact: true }).click();
    await cards.first().getByRole("link", { name: "查看 " + plugin.name + " 的评分", exact: true }).waitFor();
    assert.ok(await cards.first().getByLabel("5，满分 5 星").isVisible());
    assert.equal(await cards.count(), 22);
    await reviews.getByRole("button", { name: "撤销评分" }).click();
    await scores.getByRole("link", { name: "查看 " + plugin.name + " 的评分", exact: true }).waitFor({ state: "detached" });
    assert.equal(await cards.count(), 21);
    assert.equal(reads.filter(url => url.includes("tab=comments")).length, commentReads);
    // The history query is inactive while its own tab displays the detail page.
    const oldest = plugins[1];
    await cards.last().getByRole("link", { name: "查看 " + oldest.name + " 的评分", exact: true }).click();
    const sameTabReviews = page.getByRole("region", { name: "社区评分" });
    await sameTabReviews.getByRole("button", { name: "4 星", exact: true }).click();
    await sameTabReviews.getByText("我的评分（4 星）", { exact: true }).waitFor();
    await page.goBack();
    await cards.first().getByRole("link", { name: "查看 " + oldest.name + " 的评分", exact: true }).waitFor();
    assert.ok(await cards.first().getByLabel("4，满分 5 星").isVisible());
    assert.equal(await cards.count(), 21);
    await detail.getByLabel("账户菜单").click();
    await detail.getByRole("button", { name: "退出登录" }).click();
    await scores.waitFor({ state: "detached" });
    await navigation.getByRole("link", { name: "我的评论" }).click();
    await page.getByText(/登录后查看你参与过的插件讨论和回复|登录暂不可用/).waitFor();
    assert.equal(await items.count(), 0);
    assert.deepEqual(errors, []);
    console.log("PASS changing a rating moves it to the top, withdrawing removes it, and sign-out clears private history");
  } finally {
    await browser.close();
    await auth.deleteUser(viewer.user.id);
    await Promise.all([closeDatabase(), closeCatalogDatabase()]);
  }
}

accept().catch(error => { console.error(error); process.exitCode = 1; });
