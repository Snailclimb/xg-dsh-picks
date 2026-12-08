import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { closeDatabase } from "../../src/server/community/db";
import { getFeedback } from "../../src/server/community/feedback";
import { assertTestEnvironment, makeTestUser, testSessions } from "./test-sessions";

async function main() {
  const origin = assertTestEnvironment();
  const path = process.env.DSH_PLAYWRIGHT_MODULE;
  if (!path) throw new Error("Set DSH_PLAYWRIGHT_MODULE to the absolute path of the Playwright entry point.");
  const { chromium } = await import(pathToFileURL(path).href);
  const browser = await chromium.launch({ channel: "chrome" });
  const auth = await testSessions();
  const a = await makeTestUser(auth, "浏览器反馈甲");
  const b = await makeTestUser(auth, "浏览器反馈乙");
  const plugin = "featherhunter-dsh-prompt";

  try {
    const memberContext = await browser.newContext({ viewport: { width: 320, height: 740 } });
    const sessionGate = Promise.withResolvers<void>();
    try {
      await memberContext.addCookies(b.login.cookies.map(({ name, value }) => ({ name, value, url: origin })));
      const page = await memberContext.newPage();
      const sessionUrl = origin + "/api/account/session";
      await page.route(sessionUrl, async (route: { continue(): Promise<void> }) => {
        await sessionGate.promise;
        await route.continue();
      }, { times: 1 });
      await Promise.all([
        page.waitForRequest(sessionUrl),
        page.goto(origin + "/plugins/" + plugin, { waitUntil: "domcontentloaded" }),
      ]);
      await page.getByRole("button", { name: "资料纠错与使用反馈" }).click();
      const dialog = page.getByRole("dialog", { name: "资料纠错与使用反馈" });
      await dialog.getByText("正在读取登录状态…", { exact: true }).waitFor();
      sessionGate.resolve();
      await page.locator(".account-menu").waitFor({ state: "attached" });
      assert.ok(await dialog.isVisible(), "读取已登录账号后，已打开的纠错弹窗应保持可见");

      const issue = "安装说明中的示例路径需要更新";
      const evidence = "已对照作者文档中的安装示例";
      await dialog.getByLabel("纠错内容、问题或使用经验").fill(issue);
      await dialog.getByLabel("参考资料或验证依据").fill(evidence);
      await dialog.getByRole("button", { name: "提交反馈" }).click();
      const receipt = dialog.getByRole("status").filter({ hasText: "等待人工核对" });
      const saved = await getFeedback(await receipt.locator("code").innerText());
      assert.deepEqual(saved.input, { kind: "correction", pluginId: plugin, issue, evidence });
      console.log("PASS: mobile correction stays open through session loading and saves the submitted correction");
    } finally {
      sessionGate.resolve();
      await memberContext.close();
    }

    const context = await browser.newContext({ viewport: { width: 320, height: 740 } });
    const page = await context.newPage();
    await context.addInitScript(({ pluginId }: { pluginId: string }) => {
      if (sessionStorage.getItem("feedback-fixture-seeded")) return;
      sessionStorage.setItem("feedback-fixture-seeded", "1");
      sessionStorage.setItem("dsh-picks:feedback-draft:anonymous:correction:" + pluginId, JSON.stringify({
        fields: { issue: "旧版本纠错草稿", evidence: "<b>合成纯文本证据</b>" },
      }));
      localStorage.setItem("dsh-picks:favorites:v1", JSON.stringify([pluginId]));
    }, { pluginId: plugin });
    await page.goto(origin + "/plugins/" + plugin);
    await page.getByRole("button", { name: "资料纠错与使用反馈" }).click();
    const feedbackDialog = page.getByRole("dialog", { name: "资料纠错与使用反馈" });
    await feedbackDialog.waitFor();
    await feedbackDialog.getByRole("link", { name: "dsh-prompt" }).waitFor();
    assert.equal(await page.getByRole("link", { name: "查看资料来源" }).getAttribute("href"),
      "https://github.com/FeatherHunter/dsh-prompt");
    const issue = page.getByLabel("纠错内容、问题或使用经验");
    const evidence = page.getByLabel("参考资料或验证依据");
    await page.getByRole("heading", { name: "登录后提交插件反馈" }).waitFor();
    assert.equal(await issue.count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    const putCookie = async (person: typeof a) => {
      const cookie = person.login.headers.get("cookie")!.split(";")[0];
      const separator = cookie.indexOf("=");
      await context.addCookies([{ name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: origin }]);
    };
    let cancelled = true;
    await context.route("https://github.com/login/oauth/authorize?**", async (route: { request(): { url(): string }; fulfill(init: object): Promise<void> }) => {
      const authUrl = new URL(route.request().url());
      const target = new URL("/plugins/" + plugin + "?feedback=correction", origin);
      if (cancelled) {
        const callback = new URL("/api/auth/callback/github", origin);
        callback.searchParams.set("state", authUrl.searchParams.get("state")!);
        callback.searchParams.set("error", "access_denied");
        await route.fulfill({ status: 302, headers: { location: callback.href } });
      } else {
        // The protocol test above covers the cancellation callback. This branch
        // uses a server-created local session to exercise draft handover.
        await putCookie(a);
        assert.match(lastResume, /^[0-9a-f-]{36}$/);
        target.searchParams.set("resume", lastResume);
        await route.fulfill({ status: 302, headers: { location: target.href } });
      }
    });
    let lastResume = "";
    page.on("request", (request: { url(): string; postDataJSON(): { resume?: string } | null }) => {
      if (request.url().endsWith("/api/auth/sign-in/github")) lastResume = request.postDataJSON()?.resume ?? "";
    });
    const login = feedbackDialog.getByRole("button", { name: "登录", exact: true });
    const dialog = page.getByRole("dialog", { name: "登录" });
    const provider = dialog.getByRole("button", { name: /GitHub/ });
    await login.focus();
    await login.press("Enter");
    await dialog.waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    try {
      await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "登录", undefined, { timeout: 5000 });
    } catch (error) {
      console.error("Focus after closing login:", await page.evaluate(() => ({ active: document.activeElement?.outerHTML, dialogs: [...document.querySelectorAll('[role="dialog"]')].map(node => node.textContent?.slice(0, 80)) })));
      throw error;
    }
    assert.equal(await issue.count(), 0);

    await login.click();
    await provider.click();
    await feedbackDialog.getByRole("alert").filter({ hasText: "登录" }).waitFor();
    assert.equal(await issue.count(), 0);

    cancelled = false;
    await login.click();
    await provider.click();
    await page.getByRole("button", { name: "提交反馈" }).waitFor();
    assert.equal(await issue.inputValue(), "旧版本纠错草稿");
    assert.equal(await evidence.inputValue(), "<b>合成纯文本证据</b>");
    await putCookie(b);
    await page.reload();
    await page.getByRole("button", { name: "提交反馈" }).waitFor();
    assert.equal(await issue.inputValue(), "");
    assert.equal(await evidence.inputValue(), "");
    await putCookie(a);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.getByRole("button", { name: "提交反馈" }).waitFor();
    assert.equal(await issue.inputValue(), "旧版本纠错草稿");
    await page.getByRole("button", { name: "提交反馈" }).click();
    const receipt = page.getByRole("status").filter({ hasText: "等待人工核对" });
    await receipt.waitFor();
    const id = await receipt.locator("code").innerText();
    const input = (await getFeedback(id)).input;
    assert.deepEqual(input, { kind: "correction", pluginId: plugin, issue: "旧版本纠错草稿", evidence: "<b>合成纯文本证据</b>" });
    assert.equal(await receipt.evaluate((node: Element) => document.activeElement === node), true);

    await page.goto(origin + "/account?tab=favorites");
    const importButton = page.getByRole("button", { name: "导入本机的 1 个收藏" });
    await importButton.click();
    await page.getByRole("link", { name: "dsh-prompt", exact: true }).waitFor();
    assert.equal(await importButton.count(), 0);

    await page.goto(origin + "/?q=no-such-plugin&category=office&saved=1");
    await page.getByRole("button", { name: "查看全部精选" }).click();
    await page.waitForURL((url: URL) => url.searchParams.get("featured") === "1");
    assert.equal(new URL(page.url()).search, "?featured=1");
    await page.locator("#plugins").getByRole("link", { name: "dsh-prompt", exact: true }).waitFor();
    await page.getByLabel("更多操作", { exact: true }).click();
    await page.getByRole("link", { name: "提交插件", exact: true }).click();
    await page.waitForURL("**/submit");
    const submissionPage = page.getByRole("main");
    const repo = submissionPage.getByLabel("GitHub 仓库名称");
    await repo.fill("https://example.test/invalid");
    await submissionPage.getByLabel("推荐理由（选填）").fill("验证提交插件");
    await submissionPage.getByRole("button", { name: "提交插件", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "GitHub 仓库名称" }).waitFor();
    assert.equal(await repo.evaluate((node: Element) => document.activeElement === node), true);
    await repo.fill("https://github.com/local-fixture/synthetic-feedback-project");
    await submissionPage.getByRole("button", { name: "提交插件", exact: true }).click();
    await receipt.waitFor();
    assert.equal((await getFeedback(await receipt.locator("code").innerText())).input.kind, "submission");
    console.log("PASS: 320/390px correction and submission, OAuth cancellation roundtrip, legacy draft handover, account isolation, legacy favorites, featured filter and real database receipts");
  } finally {
    await browser.close();
    await auth.deleteUser(a.user.id);
    await auth.deleteUser(b.user.id);
    await closeDatabase();
  }
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
