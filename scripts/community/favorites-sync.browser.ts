// DSH_PLAYWRIGHT_MODULE=<playwright entry> npm run test:db -- --preview -- node --import tsx scripts/community/favorites-sync.browser.ts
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
    const auth = await testSessions();
    const viewer = await makeTestUser(auth, "跨标签收藏验收");
    const context = await browser.newContext();
    const cookie = viewer.login.headers.get("cookie")!.split(";")[0];
    const split = cookie.indexOf("=");
    await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: origin }]);

    const reader = await context.newPage();
    const writer = await context.newPage();
    const errors: string[] = [];
    for (const page of [reader, writer]) page.on("pageerror", (error: Error) => errors.push(error.message));
    const target = publicPlugins.find(plugin => plugin.id === "featherhunter-dsh-prompt")!;
    await reader.goto(origin + "/account?tab=favorites");
    const list = reader.getByRole("region", { name: "我的收藏" });
    const cards = list.getByRole("article");
    const empty = list.getByText("暂无收藏", { exact: true });
    const added = list.getByRole("link", { name: target.name, exact: true });
    await empty.waitFor();
    const openedAt = await reader.evaluate(() => performance.timeOrigin);
    await writer.goto(origin + "/plugins/" + target.id);
    await writer.bringToFront();
    const save = writer.getByRole("button", { name: "收藏 " + target.name, exact: true });
    const remove = writer.getByRole("button", { name: "取消收藏 " + target.name, exact: true });
    await save.click();
    await added.waitFor();
    assert.equal(await cards.count(), 1);
    await remove.click();
    await empty.waitFor();
    assert.equal(await cards.count(), 0);
    console.log("PASS existing favorites tab automatically displays the new card and returns to its empty state after removal");

    // Populate through the same import control available to existing users.
    const seedIds = publicPlugins.filter(plugin => plugin.id !== target.id).slice(0, 23).map(plugin => plugin.id);
    await writer.evaluate((ids: string[]) => localStorage.setItem("dsh-picks:favorites:v1", JSON.stringify(ids)), seedIds);
    await list.getByRole("button", { name: "导入本机的 23 个收藏" }).click();
    await list.getByRole("button", { name: "加载更多" }).click();
    await cards.nth(22).waitFor();
    const links = () => cards.getByRole("heading").getByRole("link").evaluateAll((nodes: HTMLAnchorElement[]) => nodes.map(node => node.pathname));
    const original = await links();
    assert.deepEqual(new Set(original), new Set(seedIds.map(id => "/plugins/" + id)));

    await writer.bringToFront();
    await save.click();
    await cards.nth(23).waitFor();
    assert.deepEqual(await links(), ["/plugins/" + target.id, ...original]);
    await remove.click();
    await added.waitFor({ state: "detached" });
    assert.deepEqual(await links(), original);
    assert.equal(await reader.evaluate(() => performance.timeOrigin), openedAt);
    console.log("PASS both expanded pages stay in order through 23 → 24 → 23 cards without reloading the reader");

    const last = cards.last().getByRole("heading").getByRole("link");
    const name = await last.innerText();
    await last.click();
    await reader.getByRole("button",{ name: "取消收藏 " + name, exact:true }).click();
    await reader.getByRole("button",{ name: "收藏 " + name, exact:true }).waitFor();
    await reader.goBack();
    await cards.nth(21).waitFor();
    assert.equal(await cards.count(),22);
    assert.equal(await list.getByRole("heading",{name,exact:true}).count(),0);
    console.log("PASS removing a favorite on its detail page preserves the second batch on return");

    await writer.locator(".account-menu summary").click();
    await writer.getByRole("button", { name: "退出登录" }).click();
    await list.waitFor({ state: "detached" });
    assert.equal(await reader.locator(".account-favorite-card").count(), 0);
    assert.deepEqual(errors, []);
    console.log("PASS signing out in the other tab clears the private list");
  } finally {
    await browser.close();
    await closeDatabase();
  }
}

accept().catch(error => { console.error(error); process.exitCode = 1; });
