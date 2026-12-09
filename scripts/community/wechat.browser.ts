import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { validProfileName } from "../../src/lib/profile";
import { closeDatabase } from "../../src/server/community/db";
import { wechatLoginConfig } from "../../src/server/community/wechat-config";
import { defaultWechatProfile } from "../../src/server/community/wechat-profile";
import { decrypt, encrypt, signature, xmlFields } from "../../src/server/community/wechat-protocol";
import { assertTestEnvironment, makeTestUser, testSessions } from "./test-sessions";

async function run() {
  const origin = assertTestEnvironment();
  const modulePath = process.env.DSH_PLAYWRIGHT_MODULE;
  const config = wechatLoginConfig();
  if (!modulePath || !config) throw new Error("Provide an isolated enabled WeChat preview and DSH_PLAYWRIGHT_MODULE");
  const { chromium } = await import(pathToFileURL(modulePath).href);
  const browser = await chromium.launch({ channel: "chrome" });
  const plugin = "featherhunter-dsh-prompt";
  const sender = "browser_" + randomUUID().replaceAll("-", "");
  let msgId = Date.now() * 1000;

  async function confirm(command: string, senderId = sender) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = randomUUID().replaceAll("-", "");

    const message = "<xml><ToUserName>gh_test</ToUserName><FromUserName>" + senderId + "</FromUserName><CreateTime>" + timestamp
      + "</CreateTime><MsgType>text</MsgType><MsgId>" + (++msgId) + "</MsgId><Content>" + command + "</Content></xml>";
    const encrypted = encrypt(config!, message);
    const query = new URLSearchParams({ timestamp, nonce, msg_signature: signature(config!.token, timestamp, nonce, encrypted) });
    const result = await fetch(origin + "/api/wechat/webhook?" + query, {
      method: "POST", body: "<xml><Encrypt>" + encrypted + "</Encrypt></xml>", signal: AbortSignal.timeout(3000),
    });
    assert.equal(result.status, 200);
    const response = await result.text();
    if (response === "success") return "";
    return xmlFields(decrypt(config!, xmlFields(response).get("Encrypt")!)).get("Content") ?? "";
  }

  async function verificationCode(senderId = sender) {
    const reply = await confirm("验证码", senderId);
    const code = reply.match(/验证码：(\d{6})/)?.[1];
    assert.ok(code, "公众号应回复六位验证码");
    return code;
  }

  try {
    const context = await browser.newContext({ hasTouch: true, viewport: { width: 320, height: 720 },
      reducedMotion: "reduce" });
    const page = await context.newPage();
    const issues: string[] = [];
    page.on("pageerror", (error: Error) => issues.push(error.message));
    let issuedCount = 0;
    let ratingWrites = 0;
    page.on("request", (request: { method(): string; url(): string }) => {
      if (request.method() === "PUT" && request.url().endsWith("/rating")) ratingWrites++;
      if (request.method() === "POST" && request.url() === origin + "/api/auth/wechat") issuedCount++;
    });
    const originPage = origin + "/plugins/" + plugin + "?q=Zotero&page=2#reviews";
    await page.goto(originPage);
    const guestStars = page.locator("#reviews").getByRole("button", { name: /^登录并评 [1-5] 星$/ });
    await guestStars.nth(4).waitFor();
    assert.equal(await guestStars.count(), 5);
    const entry = guestStars.nth(3);
    await entry.hover();
    await page.locator("#reviews").getByText("4 星", { exact: true }).waitFor();
    await entry.focus();
    assert.equal(await page.getByRole("dialog").count(), 0);
    await entry.tap();
    const dialog = page.getByRole("dialog");
    const title = dialog.getByRole("heading", { name: "选择登录方式" });
    const github = dialog.getByRole("button", { name: "GitHub 登录", exact: true });
    const wechat = dialog.getByRole("button", { name: "微信登录", exact: true });
    await title.waitFor();
    await wechat.waitFor();
    assert.equal(await title.evaluate((node: HTMLElement) => document.activeElement === node), true);
    const githubRow = await github.boundingBox();
    const wechatRow = await wechat.boundingBox();
    assert.ok(githubRow && wechatRow && githubRow.y + githubRow.height <= wechatRow.y);
    assert.equal(await wechat.getAttribute("aria-expanded"), "false");
    assert.equal(await dialog.locator(".signin-qr").count(), 0);
    await page.route("https://github.com/login/oauth/authorize?**", (route: { fulfill(options: object): Promise<void> }) =>
      route.fulfill({ contentType: "text/html", body: "<title>GitHub OAuth fixture</title>" }));
    await github.click();
    await page.waitForURL("https://github.com/login/oauth/authorize?**");
    assert.equal(issuedCount, 0);

    await page.goto(originPage);
    await entry.press("Enter");
    await wechat.click();
    await dialog.getByText(`微信扫码关注「${config.name}」，即可收到验证码`).waitFor();
    const input = dialog.getByLabel("输入公众号发来的 6 位验证码");
    await input.waitFor();
    await page.waitForFunction(() => (document.querySelector<HTMLImageElement>(".signin-qr")?.naturalWidth ?? 0) > 0);
    assert.equal(await dialog.evaluate((node: HTMLElement) => node.scrollWidth <= node.clientWidth), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const replaced = await verificationCode();
    const fresh = await verificationCode();
    assert.notEqual(fresh, replaced);
    await input.fill(replaced);
    await dialog.getByRole("alert").filter({ hasText: "验证码不正确或已失效" }).waitFor();
    const statusUrl = /\/api\/auth\/wechat\/[\da-f-]+$/;
    const cancelled = page.waitForResponse((res: { request(): { method(): string }; url(): string }) =>
      res.request().method() === "DELETE" && statusUrl.test(res.url()));
    await wechat.click();
    await cancelled;
    assert.equal(await wechat.getAttribute("aria-expanded"), "false");
    assert.equal(await dialog.locator(".signin-qr").count(), 0);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "登录并评 4 星");
    assert.equal((await (await page.request.get(origin + "/api/account/session")).json()).viewer, null);

    await page.setViewportSize({ width: 390, height: 844 });
    const issued = page.waitForResponse((res: { url(): string; status(): number }) => res.url().endsWith("/api/auth/wechat") && res.status() === 201);
    await entry.click();
    assert.equal(await wechat.getAttribute("aria-expanded"), "false");
    await wechat.click();
    assert.equal("code" in await (await issued).json(), false);
    const anotherTab = await context.newPage();
    await anotherTab.goto(origin + "/account?tab=profile");
    assert.equal((await (await anotherTab.request.get(origin + "/api/account/session")).json()).viewer, null);
    const completion = page.waitForResponse((res: { url(): string; status(): number }) => res.url().endsWith("/complete") && res.status() === 200);
    await input.fill(fresh);
    await completion;
    await page.waitForURL((url: URL) => url.hash === "#reviews" && url.searchParams.get("q") === "Zotero");
    await page.locator(".account-menu summary").waitFor();
    const account = await (await anotherTab.request.get(origin + "/api/account/session")).json();
    assert.ok(account.viewer);
    const defaults = defaultWechatProfile(account.viewer.id);
    assert.equal(account.viewer.name, defaults.name);
    assert.equal(account.viewer.image, defaults.image);
    await page.waitForFunction(() => (document.querySelector<HTMLImageElement>(".account-menu .community-avatar")?.naturalWidth ?? 0) > 0);
    await anotherTab.reload();
    await anotherTab.locator(".account-profile").getByText(account.viewer.name, { exact: true }).waitFor();
    await anotherTab.waitForFunction(() => (document.querySelector<HTMLImageElement>(".account-profile .community-avatar")?.naturalWidth ?? 0) > 0);
    await anotherTab.getByRole("button", { name: "绑定 GitHub" }).waitFor();

    const settings = anotherTab.getByRole("region", { name: "个人资料", exact: true });
    const preview = settings.locator(".account-profile");
    const editProfile = settings.getByRole("button", { name: "编辑资料" });
    const nickname = settings.getByRole("textbox", { name: "昵称" });
    const randomNickname = settings.getByRole("button", { name: "随机昵称" });
    await editProfile.click();
    await randomNickname.press("Enter");
    const firstNickname = await nickname.inputValue();
    assert.ok(validProfileName(firstNickname));
    assert.notEqual(firstNickname, defaults.name);
    await randomNickname.click();
    const nextNickname = await nickname.inputValue();
    assert.notEqual(nextNickname, firstNickname);
    await preview.getByText(nextNickname, { exact: true }).waitFor();
    assert.equal(await preview.locator(".community-avatar").getAttribute("src"), defaults.image);
    assert.equal(await anotherTab.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await nickname.fill("手动编辑的昵称");
    await preview.getByText("手动编辑的昵称", { exact: true }).waitFor();
    await settings.getByRole("button", { name: "取消" }).click();
    await preview.getByText(defaults.name, { exact: true }).waitFor();
    await editProfile.click();
    assert.equal(await nickname.inputValue(), defaults.name);
    await randomNickname.click();
    const savedNickname = await nickname.inputValue();
    await settings.getByRole("button", { name: "保存资料" }).click();
    await settings.getByText("昵称已提交，审核通过后生效。", { exact: true }).waitFor();
    await anotherTab.reload();
    await settings.getByText("新昵称正在审核，审核通过后生效。", { exact: true }).waitFor();
    assert.equal(await settings.getByText(savedNickname).count(), 0);
    await preview.getByText(defaults.name, { exact: true }).waitFor();
    assert.equal(await preview.locator(".community-avatar").getAttribute("src"), defaults.image);

    const reviews = page.getByRole("region", { name: "社区评分" });
    assert.equal(ratingWrites, 0);
    const fourStars = reviews.getByRole("button", { name: "4 星", exact: true });
    await fourStars.waitFor();
    assert.equal(await reviews.getByRole("button", { name: /^[1-5] 星$/ }).count(), 5);
    assert.equal(await reviews.getByRole("button", { name: "退出登录" }).count(), 0);
    assert.equal(await reviews.getByRole("checkbox", { name: "我使用过这个插件" }).count(), 0);
    await fourStars.press("Enter");
    await reviews.getByText("我的评分（4 星）", { exact: true }).waitFor();
    await page.reload();
    await reviews.getByText("我的评分（4 星）", { exact: true }).waitFor();
    assert.equal(await fourStars.getAttribute("aria-pressed"), "true");
    await reviews.getByRole("button", { name: "撤销评分" }).click();
    await reviews.getByText("暂无评分", { exact: true }).waitFor();
    assert.equal(await fourStars.getAttribute("aria-pressed"), "false");

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator(".account-menu summary").click();
    await page.getByRole("banner").getByRole("button", { name: "退出登录" }).click();
    await page.getByRole("banner").getByRole("button", { name: "登录", exact: true }).waitFor();

    await page.goto(origin + "/submit?type=correction&plugin=" + plugin);
    await page.getByRole("heading", { name: "登录后提交插件反馈" }).waitFor();
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await wechat.click();
    await input.fill(await verificationCode());
    await page.getByLabel("纠错内容、问题或使用经验").waitFor();
    await page.getByLabel("纠错内容、问题或使用经验").fill("本地浏览器验收草稿");
    await page.reload();
    assert.equal(await page.getByLabel("纠错内容、问题或使用经验").inputValue(), "本地浏览器验收草稿");
    const guest = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
    const directory = await guest.newPage();
    directory.on("pageerror", (error: Error) => issues.push(error.message));
    await directory.goto(origin + "/?sort=stars&page=2#plugins");
    const mark = directory.locator("#plugins article[data-plugin]").nth(5).getByRole("button", { name: /收藏/ });
    await mark.scrollIntoViewIfNeeded();
    await mark.click();
    const top = await directory.evaluate(() => scrollY);
    const modal = directory.getByRole("dialog");
    await modal.getByRole("button", { name: "微信登录", exact: true }).click();
    await modal.getByLabel("输入公众号发来的 6 位验证码").fill(await verificationCode());
    await directory.locator(".account-menu summary").waitFor();
    const location = new URL(directory.url());
    assert.equal(location.searchParams.get("sort"), "stars");
    assert.equal(location.searchParams.get("page"), "2");
    await directory.waitForFunction((expected: number) => Math.abs(scrollY - expected) <= 2, top);
    await guest.close();
    const auth = await testSessions();
    const member = await makeTestUser(auth, "微信绑定浏览器测试");
    const linking = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      await linking.addCookies(member.login.cookies.map(({ name, value }) => ({ name, value, url: origin })));
      const profile = await linking.newPage();
      profile.on("pageerror", (error: Error) => issues.push(error.message));
      await profile.goto(origin + "/account?tab=profile");
      await profile.getByRole("button", { name: "绑定公众号微信" }).click();
      const bind = profile.getByRole("dialog");
      await bind.getByRole("img", { name: config.name + "公众号二维码" }).waitFor();
      await bind.getByLabel("输入公众号发来的 6 位验证码").fill(await verificationCode("binding_" + randomUUID()));
      await profile.getByText("已绑定公众号微信。", { exact: true }).waitFor();
      const linked = await (await profile.request.get(origin + "/api/account/session")).json();
      assert.equal(linked.viewer?.id, member.user.id);
      assert.equal(linked.loginMethods.wechat, true);
    } finally {
      await linking.close();
      await auth.deleteUser(member.user.id);
    }
    assert.deepEqual(issues, []);
    console.log("Chromium: mobile and desktop login, keyword codes, cancellation, retry, directory scroll, feedback drafts, rating and explicit account linking passed");
  } finally {
    await browser.close();
    await closeDatabase();
  }
}

void run().catch(error => { console.error(error); process.exitCode = 1; });
