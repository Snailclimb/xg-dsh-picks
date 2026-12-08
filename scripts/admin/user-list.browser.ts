// Run inside npm run test:db -- --preview, with DSH_PLAYWRIGHT_MODULE pointing to Playwright.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { eq } from "drizzle-orm";
import { closeAdminDatabase } from "../../src/server/admin/db";
import { createStaff, initializeFirstAdmin } from "../../src/server/admin/staff";
import { closeDatabase, database } from "../../src/server/community/db";
import { user } from "../../src/server/community/auth-schema";
import { wechatIdentity } from "../../src/server/community/schema";
import { assertTestEnvironment } from "../community/test-sessions";

async function accept() {
  const origin = assertTestEnvironment();
  assert.equal(process.env.DSH_TEST_DB_MANAGED, "1");
  const { chromium } = await import(pathToFileURL(process.env.DSH_PLAYWRIGHT_MODULE!).href);
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const admin = { username: "list-admin", displayName: "管理员甲", role: "admin" as const, password: randomUUID() };
    const other = { ...admin, username: "list-other", displayName: "管理员乙", password: randomUUID() };
    const editor = { ...admin, username: "list-editor", role: "editor" as const, password: randomUUID() };
    assert.ok((await initializeFirstAdmin(admin)).ok);
    assert.ok((await createStaff(other)).ok);
    assert.ok((await createStaff(editor)).ok);
    const login = async (account: typeof admin | typeof editor) => {
      const context = await browser.newContext();
      const res = await context.request.post(origin + "/admin/api/auth/login", {
        headers: { origin }, data: { username: account.username, password: account.password },
      });
      assert.equal(res.status(), 200);
      return context;
    };
    const [writer, reader, restricted] = await Promise.all([login(admin), login(other), login(editor)]);
    for (const endpoint of ["/admin/api/site-users", "/admin/api/staff"]) {
      assert.equal((await restricted.request.get(origin + endpoint)).status(), 403);
    }
    const search = "分页测试";
    await database().insert(user).values(Array.from({ length: 26 }, (_, i) => ({
      name: search + i, email: randomUUID() + "@example.test", createdAt: new Date(1_700_000_000_000 + i),
    })));
    const actor = await writer.newPage();
    const observer = await reader.newPage();
    const errors: string[] = [];
    for (const page of [actor, observer]) page.on("pageerror", (e: Error) => errors.push(e.message));
    const base = origin + "/admin/users";

    const namesakes = await database().insert(user).values([0, 1].map(i => ({
      name: "公众号用户", email: randomUUID() + "@example.test", createdAt: new Date(1_700_000_000_000 + 100 + i),
    }))).returning({ id: user.id });
    await database().insert(wechatIdentity).values(namesakes.map(({ id }) => ({
      appId: "list-wechat-test", openId: randomUUID(), userId: id,
    })));
    await writer.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    const { id } = namesakes[0]!;
    const shortId = id.slice(0, 8);
    const filtered = base + "?tab=site&method=wechat";
    await actor.goto(filtered);
    const table = actor.getByRole("table", { name: "站点用户" });
    assert.equal(await table.getByRole("link", { name: "公众号用户", exact: true }).count(), 2);
    const copyId = actor.getByRole("button", { name: `复制站内 ID ${shortId}`, exact: true });
    const row = table.getByRole("row").filter({ has: copyId });
    assert.equal(await row.locator("code").textContent(), `ID ${shortId}`);
    await row.getByText("公众号", { exact: true }).waitFor();
    await copyId.click();
    await actor.getByRole("status").filter({ hasText: "站内 ID 已复制" }).waitFor();
    assert.equal(await actor.evaluate(() => navigator.clipboard.readText()), id);

    const viewport = actor.viewportSize()!;
    await actor.setViewportSize({ width: 390, height: 844 });
    assert.equal(await table.evaluate((node: HTMLElement) => {
      const wrap = node.parentElement!;
      return wrap.scrollWidth <= wrap.clientWidth;
    }), true, "site users must fit on a narrow screen");
    await row.getByRole("link", { name: "查看详情", exact: false }).click();
    await actor.waitForURL((url: URL) => url.pathname === "/admin/users/site/" + id);
    await actor.getByText(id, { exact: true }).waitFor();
    await copyId.waitFor();
    await actor.getByRole("link", { name: "返回用户列表" }).click();
    await actor.waitForURL((url: URL) => url.pathname === "/admin/users" && url.searchParams.get("method") === "wechat");
    assert.equal(await actor.getByLabel("登录方式").inputValue(), "wechat");
    for (const searchId of [shortId, id]) {
      await actor.getByLabel("搜索用户").fill(searchId);
      await actor.getByRole("button", { name: "筛选" }).click();
      await actor.getByText("本页 1 条，共 1 条").waitFor();
      await copyId.waitFor();
    }
    const profileName = "用户自选昵称";
    await database().update(user).set({ profileName }).where(eq(user.id, id));
    await actor.getByLabel("搜索用户").fill("自选昵称");
    await actor.getByRole("button", { name: "筛选" }).click();
    await row.getByRole("link", { name: profileName, exact: true }).click();
    await actor.getByRole("heading", { name: profileName, exact: true }).waitFor();
    await actor.setViewportSize(viewport);
    console.log("PASS namesakes can be distinguished, copied, opened on mobile and found by ID or saved nickname");

    let reads = 0;
    actor.on("request", (r: { url(): string }) => { if (r.url().startsWith(origin + "/admin/api/site-users?")) reads++; });
    await actor.goto(base);
    await actor.getByLabel("搜索用户").fill(search);
    await actor.getByLabel("账号状态").selectOption("active");
    await actor.getByLabel("登录方式").selectOption("none");
    await actor.getByRole("button", { name: "筛选" }).click();
    await actor.getByText("本页 25 条，共 26 条").waitFor();
    await actor.getByRole("link", { name: "下一页" }).click();
    await actor.getByText("本页 1 条，共 26 条").waitFor();
    const secondPage = actor.url();
    const assertPosition = (address: string) => assert.deepEqual(
      [...new URL(address).searchParams].sort(), [...new URL(secondPage).searchParams].sort());
    assert.equal(reads, 0, "server-rendered pages must not repeat the initial list request");
    const lastName = search + "0";
    await observer.goto(secondPage);
    await observer.getByRole("link", { name: lastName, exact: true }).waitFor();

    const focusObserver = async () => {
      const response = observer.waitForResponse((r: { url(): string; status(): number }) =>
        r.url().startsWith(origin + "/admin/api/site-users?") && r.status() === 200);
      await observer.bringToFront();
      // Headless Chrome may keep multiple windows visible.
      await observer.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
      await response;
    };
    const target = actor.getByRole("link", { name: lastName, exact: true });
    await target.click();
    await actor.waitForURL((url: URL) => url.pathname.startsWith("/admin/users/site/"));
    const detail = actor.url();
    const act = async (button: string, message: string) => {
      await actor.getByLabel("理由（必填）", { exact: true }).fill("用户列表隔离验收");
      await actor.getByLabel("我已确认要执行这项操作").check();
      await actor.getByRole("button", { name: button, exact: true }).click();
      await actor.getByRole("status").filter({ hasText: message }).waitFor();
    };
    await act("停用账号", "已停用");
    await actor.getByRole("link", { name: "返回用户列表" }).click();
    await actor.getByText("本页 0 条，共 25 条").waitFor();
    assertPosition(actor.url());
    assert.equal(await actor.getByLabel("登录方式").inputValue(), "none");
    await actor.getByRole("link", { name: "回到第一页" }).waitFor();
    await focusObserver();
    await observer.getByText("本页 0 条，共 25 条").waitFor();
    assertPosition(observer.url());

    await actor.goto(detail);
    await act("恢复账号", "已恢复");
    await actor.goBack();
    await target.waitFor();
    await actor.getByText("本页 1 条，共 26 条").waitFor();
    assertPosition(actor.url());
    await focusObserver();
    await observer.getByText("本页 1 条，共 26 条").waitFor();
    console.log("PASS suspend and resume on page two: filters, cursor, totals, return link, browser Back and another admin's tab");

    await actor.goto(base + "?tab=staff&status=pending_setup");
    const form = actor.locator("form").filter({ has: actor.getByRole("button", { name: "创建账号" }) });
    await form.getByLabel("用户名").fill("new-list-staff");
    await form.getByLabel("显示名称").fill("分页后台账号");
    await form.getByLabel("当前管理员密码").fill(admin.password);
    await form.getByRole("button", { name: "创建账号" }).click();
    const staff = actor.getByRole("link", { name: "new-list-staff" });
    await staff.waitFor();
    await actor.getByText("一次性设置凭证（只显示这一次）").waitFor();
    await staff.click();
    const statusCard = actor.locator(".admin-card").filter({ has: actor.getByRole("heading", { name: "停用与恢复" }) });
    await statusCard.getByLabel("理由（停用必填）").fill("停用测试账号");
    await statusCard.getByLabel("确认停用").check();
    await statusCard.getByRole("button", { name: "停用账号" }).click();
    await actor.getByRole("status").filter({ hasText: "账号已停用" }).waitFor();
    await actor.getByRole("link", { name: "返回用户列表" }).click();
    await actor.getByText("本页 0 条，共 0 条").waitFor();
    assert.equal(new URL(actor.url()).searchParams.get("tab"), "staff");
    assert.equal(new URL(actor.url()).searchParams.get("status"), "pending_setup");
    console.log("PASS staff creation updates the list and retains the one-time credential; disabling removes the pending account");

    await reader.clearCookies();
    await observer.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
    await observer.getByText("无法读取账号列表").waitFor();
    assert.equal(await observer.locator("tbody tr").count(), 0);
    assert.deepEqual(errors, []);
    console.log("PASS editor denied; expired session no longer displays cached accounts");
  } finally {
    await browser.close();
    await Promise.all([closeDatabase(), closeAdminDatabase()]);
  }
}
accept().catch(error => { console.error(error); process.exitCode = 1; });
