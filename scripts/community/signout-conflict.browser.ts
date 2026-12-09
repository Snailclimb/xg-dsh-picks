// DSH_PLAYWRIGHT_MODULE=<playwright entry> npm run test:db -- --preview -- node --import tsx scripts/community/signout-conflict.browser.ts
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { closeDatabase } from "../../src/server/community/db";
import { assertTestEnvironment, makeTestUser, testSessions } from "./test-sessions";

async function accept() {
  const origin = assertTestEnvironment();
  assert.equal(process.env.DSH_TEST_DB_MANAGED, "1");
  const { chromium } = await import(pathToFileURL(process.env.DSH_PLAYWRIGHT_MODULE!).href);
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const auth = await testSessions();
    const viewer = await makeTestUser(auth, "退出重试验收");
    const context = await browser.newContext();
    const cookie = viewer.login.headers.get("cookie")!.split(";")[0];
    const split = cookie.indexOf("=");
    await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: origin }]);
    const page = await context.newPage();
    await page.goto(origin + "/account?tab=profile");
    const menu = page.getByLabel("账户菜单");
    const logout = page.getByRole("button", { name: "退出登录" });
    const openedAt = await page.evaluate(() => performance.timeOrigin);
    await menu.click();
    await page.route("**/api/auth/sign-out", (route: { fulfill(options: object): Promise<void> }) =>
      route.fulfill({ status: 409, json: { error: "AUTH_TRANSITION_BUSY" } }), { times: 1 });
    await logout.click();
    const warning = page.getByRole("alert").filter({ hasText: "这个浏览器还有一次登录或退出正在处理" });
    await warning.waitFor();

    // A real pointer click must reach the menu even while the warning is visible.
    await menu.press("Escape");
    await menu.click();
    assert.ok(await warning.isVisible());
    await logout.click();
    await page.locator("button.account-login").waitFor();
    assert.equal(await page.evaluate(() => performance.timeOrigin), openedAt);
    const session = await (await context.request.get(origin + "/api/account/session")).json();
    assert.equal(session.viewer, null);
    console.log("PASS sign-out retries without a reload while the conflict message is visible");
  } finally {
    await browser.close();
    await closeDatabase();
  }
}

accept().catch(error => { console.error(error); process.exitCode = 1; });
