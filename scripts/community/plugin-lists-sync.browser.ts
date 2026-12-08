// DSH_PLAYWRIGHT_MODULE=<playwright entry> npm run test:db -- --preview -- node --import tsx scripts/community/plugin-lists-sync.browser.ts
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { publicPlugins } from "../../src/data/public-catalog";
import { closeDatabase } from "../../src/server/community/db";
import { assertTestEnvironment, makeTestUser, testSessions } from "./test-sessions";

async function accept() {
  const origin = assertTestEnvironment();
  assert.equal(process.env.DSH_TEST_DB_MANAGED, "1");
  const { chromium } = await import(pathToFileURL(process.env.DSH_PLAYWRIGHT_MODULE!).href);
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const person = await makeTestUser(await testSessions(), "插件清单验收");
    const context = await browser.newContext();
    const cookie = person.login.headers.get("cookie")!.split(";")[0];
    const split = cookie.indexOf("=");
    await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: origin }]);
    const account = await context.newPage();
    const detail = await context.newPage();
    const errors: string[] = [];
    for (const page of [account, detail]) page.on("pageerror", (error: Error) => errors.push(error.message));
    const [a] = publicPlugins;
    await account.goto(origin + "/account?tab=favorites");
    await account.getByRole("button", { name: "管理插件清单" }).click();
    const manager = account.getByRole("dialog", { name: "我的插件清单" });
    const create = manager.getByRole("button", { name: "从收藏新建清单" });
    await create.waitFor();
    assert.ok(await create.isDisabled());

    await detail.goto(origin + "/plugins/" + a.id);
    await detail.getByRole("button", { name: "收藏 " + a.name, exact: true }).click();
    await create.click();
    await manager.getByRole("checkbox", { name: a.name, exact: true }).check();
    await manager.getByLabel("清单名称").fill("常用清单");

    await manager.getByRole("button", { name: "保存清单" }).click();
    await manager.getByRole("heading", { name: "常用清单" }).waitFor();
    await manager.getByText("1 个插件 · 仅自己可见").waitFor();
    await detail.getByRole("button", { name: "更多" }).click();
    assert.equal(await detail.getByRole("button", { name: "加入清单" }).count(), 0);
    assert.deepEqual(errors, []);
    console.log("PASS favorites synchronize and lists can be created from the account page");
  } finally {
    await browser.close();
    await closeDatabase();
  }
}

accept().catch(error => { console.error(error); process.exitCode = 1; });
