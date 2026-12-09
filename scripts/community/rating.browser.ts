import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { closeDatabase } from "../../src/server/community/db";
import { assertTestEnvironment, makeTestUser, testSessions } from "./test-sessions";

async function main() {
  const origin = assertTestEnvironment();
  const modulePath = process.env.DSH_PLAYWRIGHT_MODULE;
  if (!modulePath) throw new Error("Set DSH_PLAYWRIGHT_MODULE to the Playwright entry point.");
  const { chromium } = await import(pathToFileURL(modulePath).href);
  const browser = await chromium.launch({ channel: "chrome" });
  const auth = await testSessions();
  const person = await makeTestUser(auth, "评分浏览器测试");
  try {
    const context = await browser.newContext({ hasTouch: true, viewport: { width: 390, height: 844 } });
    const cookie = person.login.headers.get("cookie")!.split(";")[0];
    const separator = cookie.indexOf("=");
    await context.addCookies([{ name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: origin }]);
    const page = await context.newPage();
    const pluginUrl = origin + "/plugins/featherhunter-dsh-prompt";
    await page.goto(pluginUrl);
    const reviews = page.getByRole("region", { name: "社区评分" });
    const four = reviews.getByRole("button", { name: "4 星", exact: true });
    const five = reviews.getByRole("button", { name: "5 星", exact: true });
    const revoke = reviews.getByRole("button", { name: "撤销评分" });
    const ratingUrl = origin + "/api/plugins/featherhunter-dsh-prompt/rating";
    let writes = 0;
    page.on("request", (request: { url(): string; method(): string }) => {
      if (request.url() === ratingUrl && request.method() === "PUT") writes++;
    });
    await four.waitFor();
    assert.equal(await reviews.getByRole("button", { name: /^[1-5] 星$/ }).count(), 5);
    assert.equal(await reviews.getByRole("checkbox", { name: "我使用过这个插件" }).count(), 0);
    assert.equal(await reviews.getByRole("button", { name: "保存评分" }).count(), 0);
    assert.equal(await revoke.count(), 0);

    const layout = () => page.evaluate(() => ({
      height: document.getElementById("reviews")!.getBoundingClientRect().height,
      commentsTop: document.getElementById("comments")!.getBoundingClientRect().top,
      scroll: window.scrollY,
    }));
    await page.evaluate(() => document.fonts.ready.then(() => true));
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await four.evaluate((node: HTMLElement) => node.scrollIntoView({ block: "center", behavior: "instant" }));
      await page.mouse.move(0, 0);
      const before = await layout();
      for (const value of [1, 2, 3, 4, 5, 1]) {
        await reviews.getByRole("button", { name: value + " 星", exact: true }).hover();
        await reviews.getByText(value + " 星", { exact: true }).waitFor();
        assert.deepEqual(await layout(), before, width + "px hover " + value);
      }
      await page.mouse.move(0, 0);
      assert.deepEqual(await layout(), before);
    }
    assert.equal(writes, 0);
    await four.tap();
    await reviews.getByText("我的评分（4 星）", { exact: true }).waitFor();
    assert.equal(await four.getAttribute("aria-pressed"), "true");
    await four.focus();
    await page.keyboard.press("Tab");
    assert.equal(await five.evaluate((node: HTMLElement) => node === document.activeElement), true);
    assert.equal(await five.getAttribute("aria-pressed"), "false");
    assert.equal(writes, 1);

    await page.route(ratingUrl, (route: { fulfill(options: object): Promise<void> }) =>
      route.fulfill({ status: 503, json: { error: "UNAVAILABLE" } }), { times: 1 });
    await page.keyboard.press("Space");
    const error = reviews.getByRole("alert").filter({ hasText: "操作未完成" });
    await error.waitFor();
    assert.equal(await four.getAttribute("aria-pressed"), "true");
    assert.equal(await five.evaluate((node: HTMLElement) => node === document.activeElement), true);
    await page.keyboard.press("Enter");
    await reviews.getByText("我的评分（5 星）", { exact: true }).waitFor();
    assert.equal(writes, 3);
    await page.reload();
    await reviews.getByText("我的评分（5 星）", { exact: true }).waitFor();
    await revoke.click();
    await revoke.waitFor({ state: "detached" });
    await reviews.getByText("暂无评分", { exact: true }).waitFor();

    const comments = page.getByRole("region", { name: "评论", exact: true });
    assert.equal(await comments.getByText("使用经历", { exact: true }).count(), 0);
    assert.equal(await comments.getByRole("combobox").count(), 0);
    const body = "用于验收的评论";
    await comments.getByLabel("评论正文").fill(body);
    await comments.getByRole("button", { name: "发表评论", exact: true }).click();
    await page.getByText("评论已提交审核", { exact: true }).waitFor();
    assert.equal(await comments.getByText("用过", { exact: true }).count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.goto(origin + "/account?tab=comments");
    const history = page.getByRole("region", { name: "我的评论" });
    await history.getByText("待审核", { exact: true }).waitFor();

    assert.equal(await history.getByText(body, { exact: true }).count(), 0);

    const guestContext = await browser.newContext();
    const guest = await guestContext.newPage();
    await guest.goto(pluginUrl);
    const publicComments = guest.getByRole("region", { name: "评论", exact: true });
    await publicComments.getByText("还没有评论", { exact: true }).waitFor();
    assert.equal(await publicComments.getByText(body, { exact: true }).count(), 0);
    console.log("PASS: tap saves a rating, keyboard activation updates it, failure preserves it, and revoke clears it. Comment visibility still works.");
  } finally {
    await browser.close();
    await auth.deleteUser(person.user.id);
    await closeDatabase();
  }
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
