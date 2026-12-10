// Run in the managed preview with CATALOG_EDIT_MODE=db and PUBLIC_CATALOG_MODE=file.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { eq } from "drizzle-orm";
import { findPlugins, initialFilters, sortOptions } from "../../src/lib/filters";
import { listPlugins } from "../../src/server/catalog/store";
import { defaultCategories } from "../../src/data/category-ids";
import { fileCatalog } from "../../src/data/public-catalog";
import { createStaff, initializeFirstAdmin } from "../../src/server/admin/staff";
import { closeAdminDatabase } from "../../src/server/admin/db";
import { catalogDatabase, closeCatalogDatabase } from "../../src/server/catalog/db";
import { catalogPlugin, catalogPluginRevision, catalogRelease, catalogReleaseState, type ReleaseInputPackage } from "../../src/server/catalog/schema";
import { database, closeDatabase } from "../../src/server/community/db";
import { comments, feedback, reports } from "../../src/server/community/schema";
import { repositorySyncRun } from "../../src/server/repository-sync/schema";
import { assertTestEnvironment, makeTestUser, testSessions } from "../community/test-sessions";
import type { pluginCardPage } from "../../src/server/catalog/plugin-card-page";

async function accept() {
  const origin = assertTestEnvironment();
  assert.equal(process.env.DSH_TEST_DB_MANAGED, "1");
  assert.equal(process.env.CATALOG_EDIT_MODE, "db");
  const { chromium } = await import(pathToFileURL(process.env.DSH_PLAYWRIGHT_MODULE!).href);
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const admin = { username: "query-admin", password: randomUUID(), displayName: "甲", role: "admin" as const };
    const editor = { username: "query-editor", password: randomUUID(), displayName: "乙", role: "editor" as const };
    assert.ok((await initializeFirstAdmin(admin)).ok);
    assert.ok((await createStaff(editor)).ok);
    const contexts = await Promise.all([admin,editor].map(async account => {
      const context = await browser.newContext();
      const res = await context.request.post(origin + "/admin/api/auth/login", { headers: { origin }, data: { username: account.username, password: account.password } });
      assert.equal(res.status(),200);
      return context;
    }));
    const [a,b] = contexts;
    const noSession = await browser.newContext();
    assert.equal((await noSession.request.get(origin + "/admin/api/plugins?view=cards")).status(),401);
    assert.equal((await b.request.post(origin + "/admin/api/tasks/repository-sync", {
      headers: {origin, "idempotency-key":randomUUID()}, data:{retryOf:randomUUID()},
    })).status(),403);
    const db = catalogDatabase();
    const editorial = JSON.parse(await readFile("content/plugins/editorial.json","utf8")) as { id: string; publicationStatus: string }[];
    const pkg: ReleaseInputPackage = { schemaVersion: 1, generatedAt: new Date().toISOString(), sourceCommit: "a".repeat(40),
      dataFingerprint: "b".repeat(64), baselineReleaseId: null, assets: {}, affectedPluginIds: [], editorial, groups: [], reviews: [],
      selected: { pluginRevisionIds: [],groupRevisionIds: [] }, icons: { iconByPlugin: {},authorLogos: {} },
      observation: { id: "fixture",snapshot: { schemaVersion: 1, repositories: {}, plugins: {} } } };
    pkg.categories = [...defaultCategories,
      { id: "old-office", label: "旧办公", task: "", redirectTo: "workspace" },
      { id: "legacy-office", label: "历史办公", task: "", redirectTo: "old-office" },
      { id: "workspace", label: "工作区办公", task: "", redirectTo: null },
    ];
    await db.insert(catalogRelease).values({ id: "fixture", status: "succeeded", sourceCommit: pkg.sourceCommit, dataFingerprint: pkg.dataFingerprint, inputPackage: pkg });
    await db.insert(catalogReleaseState).values({ activeReleaseId: "fixture" });
    await db.insert(catalogPlugin).values(editorial.map(({ id }) => ({ id })));
    const get = async (path: string) => {
      const res = await a.request.get(origin + path);
      assert.equal(res.status(), 200, path + " " + await res.text());
      return res.json();
    };
    const page = await a.newPage();
    const errors: string[] = [];
    page.on("pageerror",(e: Error) => errors.push(e.message));
    let batches = 0;
    page.on("request",(r: { url(): string }) => { if (new URL(r.url()).searchParams.get("view") === "cards") batches++; });
    await page.goto(origin + "/admin/plugins");
    const cards = page.locator("#admin-plugin-grid article");
    for (let batch = 1; batch <= 4; batch++) {
      if (batch > 1) await page.getByRole("button",{ name: "加载更多" }).click();
      await cards.nth(batch * 24 - 1).waitFor();
      assert.equal(await cards.count(),batch * 24);
      assert.equal(batches,batch - 1);
    }
    const target = cards.nth(78).getByRole("link",{name: /^编辑 /});
    await target.click();
    await page.waitForURL((url: URL) => url.pathname.startsWith("/admin/plugins/"));
    await page.goBack();
    await cards.nth(95).waitFor();
    await target.click();
    await page.getByRole("link", { name: "返回插件列表" }).click();
    await cards.nth(95).waitFor();
    await page.waitForFunction(() => document.activeElement?.hasAttribute("data-edit-id"));
    assert.equal(new URL(page.url()).searchParams.get("page"),"4");
    console.log("PASS database cards SSR + three reads, 96 cards, browser back and return link");
    for (const { id: sort } of sortOptions) {
      const ids: string[] = [];
      let cursor: string | null = null;
      let at = 0;
      do {
        const params = new URLSearchParams({view:"cards",sort});
        if (cursor) params.set("cursor",cursor);
        const result = await get("/admin/api/plugins?" + params) as Awaited<ReturnType<typeof pluginCardPage>>;
        ids.push(...result.items.map(row => row.id));
        at = result.at;
        cursor = result.nextCursor;
      } while (cursor);
      const plugins = editorial.filter(e => e.publicationStatus === "published").map(e => fileCatalog.publicPlugin(e.id)!);
      assert.ok(plugins.every(Boolean));
      assert.deepEqual(ids, findPlugins(plugins,{ ...initialFilters,sort }, new Set(),at).map(p => p.id));
    }
    for (const q of ["dsh", "DSH", "插件", "does-not-match-a-plugin"]) {
      const { items: matching } = await listPlugins({ q, status: "published", all: true });
      const params = new URLSearchParams({ view: "cards", q });
      const readPage = async () => await get("/admin/api/plugins?" + params) as Awaited<ReturnType<typeof pluginCardPage>>;
      const firstPage = await readPage();
      const expected = findPlugins(matching.map(row => fileCatalog.publicPlugin(row.id)!), initialFilters, new Set(), firstPage.at);
      const hits = (name: string) => Number(name.normalize("NFKC").toLowerCase().includes(q.toLowerCase()));
      expected.sort((a,b) => hits(b.name) - hits(a.name));
      let result = firstPage;
      for (let offset = 0; offset < 96; offset += 24) {
        assert.deepEqual(result.items.map(row => row.id), expected.slice(offset, offset + 24).map(row => row.id));
        assert.equal(result.total, expected.length);
        assert.equal(result.version, firstPage.version);
        assert.equal(Boolean(result.nextCursor), expected.length > offset + 24);
        if (!result.nextCursor || offset + 24 === 96) break;
        params.set("cursor", result.nextCursor);
        result = await readPage();
      }
    }
    console.log("PASS four sorts match across every page; search order, total and version agree through four batches");
    const draftId = "historical-category-fixture";
    await db.insert(catalogPlugin).values({ id: draftId });
    await db.insert(catalogPluginRevision).values({
      pluginId: draftId, state: "editing", fields: { name: "历史分类草稿", category: "legacy-office" },
    });
    const legacy = await listPlugins({ q: "workspace", status: "draft", all: true });
    assert.ok(legacy.items.some(row => row.id === draftId));
    const drafts = await get("/admin/api/plugins?view=cards&status=draft&q=workspace");
    const draft = drafts.items.find((row: { id: string }) => row.id === draftId);
    assert.equal(draft?.plugin.category, "workspace");
    assert.equal(draft.categoryLabel, "工作区办公");
    console.log("PASS draft search follows database category redirects with a file-mode public directory");
    // A revision beyond the requested page must still invalidate the list-wide digest.
    const beforeEdit = await get("/admin/api/plugins?view=cards");
    const secondPageUrl = "/admin/api/plugins?view=cards&cursor=" + beforeEdit.nextCursor;
    const secondPage = await get(secondPageUrl);
    const thirdPage = await get("/admin/api/plugins?view=cards&cursor=" + secondPage.nextCursor);
    const offPage = thirdPage.items[0];
    await db.insert(catalogPluginRevision).values({ pluginId: offPage.id, fields: { name: offPage.name } });
    const expired = await a.request.get(origin + secondPageUrl);
    assert.equal(expired.status(), 409);
    assert.equal((await expired.json()).error, "CURSOR_STALE");
    console.log("PASS editing a third-page revision expires the cursor for page two");
    const first = await get("/admin/api/plugins?view=cards");
    const changed = first.items[0].id;
    await db.insert(catalogPluginRevision).values({ pluginId: changed, fields: { name: "changed-name" }, intent: "unpublish" });
    const stale = await a.request.get(origin + "/admin/api/plugins?view=cards&cursor=" + first.nextCursor);
    assert.equal(stale.status(),409);
    assert.equal((await get("/admin/api/plugins?view=cards&status=unpublished&q=changed-name")).items[0].id,changed);
    const picker = await get("/admin/api/plugins?view=baseline-published&q=" + changed);
    assert.ok(picker.items.some((p: { id: string }) => p.id === changed));
    await page.goto(origin + "/admin/groups");
    await page.getByText("新建分组",{exact:false}).first().click();
    const member = page.getByRole("group",{name:/分组成员/});
    const search = member.getByRole("textbox");
    await search.fill(changed);
    await member.getByRole("checkbox").first().check();
    await search.fill("no-results-for-query");
    await member.getByText("没有匹配的插件。").waitFor();
    await member.getByRole("button",{name:/移除 /}).waitFor();
    console.log("PASS stale cursor, pending removal and published group selection survive search");
    const auth = await testSessions();
    const actor = await makeTestUser(auth,"队列作者");
    await database().insert(feedback).values(Array.from({ length: 27 }, (_, i) => ({
      userId: actor.user.id, kind: "support" as const, input: {kind: "support" as const, topic: "help" as const, issue: "队列验收 "+i},
      submissionKey: randomUUID(), submissionHash:"b".repeat(64),
    })));
    await database().insert(feedback).values(Array.from({ length: 26 }, () => ({
      userId: actor.user.id, kind: "correction" as const, pluginId: changed,
      input: { kind: "correction" as const, pluginId: changed, issue: "资料修正", evidence: "" },
      submissionKey: randomUUID(), submissionHash: "e".repeat(64),
    })));
    const support = await get("/admin/api/feedback?kind=support");
    assert.equal(support.items.length, 25);
    assert.ok(!JSON.stringify(support).includes("队列验收"));
    assert.equal((await a.request.get(origin + "/admin/api/feedback?kind=invalid")).status(), 422);
    assert.equal((await b.request.get(origin + "/admin/api/feedback?contributor=" + actor.user.id)).status(), 403);
    const editorList = await (await b.request.get(origin + "/admin/feedback?kind=support")).text();
    assert.ok(!editorList.includes("队列验收") && !editorList.includes(actor.user.id) && !editorList.includes(actor.user.email));
    await page.goto(origin + "/admin/feedback?status=pending");
    await page.getByRole("navigation", { name: "按反馈来源筛选" }).getByRole("link", { name: "站点求助" }).click();
    await page.waitForURL((url: URL) => url.searchParams.get("kind") === "support");
    await page.getByRole("link",{name:"下一页"}).click();
    await page.waitForURL((url: URL) => url.searchParams.has("cursor"));
    const returnUrl = page.url();
    assert.equal(new URL(returnUrl).searchParams.get("kind"), "support");
    for (const label of ["资料反馈", "已处理"]) {
      const href = await page.locator("main nav").getByRole("link", { name: label }).getAttribute("href");
      assert.ok(!new URL(href, origin).searchParams.has("cursor"));
    }
    const feedbackLink = page.getByRole("link",{name:"查看申请"}).first();
    await feedbackLink.click();
    await page.getByLabel("处理结果").selectOption("resolve");
    await page.getByLabel(/处理说明/).fill("核对完成");
    await Promise.all([
      page.waitForResponse((r: { url(): string; status(): number }) => r.url().includes("/admin/api/feedback/") && r.status() === 200),
      page.getByRole("button", { name: "保存处理结果" }).click(),
    ]);
    await page.getByRole("link",{name:"返回反馈队列"}).click();
    await page.waitForURL(returnUrl);
    await page.waitForFunction(() => document.querySelectorAll("tbody tr").length === 1);
    console.log("PASS reviewing feedback restores the filtered second page and removes the resolved item");
    await database().insert(comments).values(Array.from({ length: 27 }, (_, i) => ({
      userId: actor.user.id, pluginId: changed, body: "分页待审评论 " + i, status: "pending" as const,
      submissionKey: randomUUID(), submissionHash: "a".repeat(64),
    })));
    await page.goto(origin + "/admin/reports");
    await page.getByRole("button", { name: "加载更多" }).click();
    const pendingCards = page.locator("section.admin-card");
    await pendingCards.nth(26).waitFor();
    const lastComment = await pendingCards.last().locator("blockquote").innerText();
    await pendingCards.last().getByRole("button", { name: "通过并发布" }).click();
    await page.getByText(lastComment, { exact: true }).waitFor({ state: "detached" });
    assert.equal(await pendingCards.count(), 26);
    console.log("PASS approving a second-page comment keeps both batches expanded");
    const receipts = await Promise.all(Array.from({ length: 12 },(_,i) => makeTestUser(auth,"举报者"+i)));
    const [comment] = await database().insert(comments).values({ userId: actor.user.id, pluginId: changed,
      status: "visible", body:"用于两个工作人员审核的公开评论", submissionKey:randomUUID(),submissionHash:"c".repeat(64) }).returning();
    await database().insert(reports).values(receipts.map(r => ({ commentId:comment.id,userId:r.user.id,reason:"spam" as const })));
    const queue = await get("/admin/api/reports?mode=pending");
    assert.equal(queue.items.length,1);
    const editorQueue = await (await b.request.get(origin + "/admin/api/reports?mode=pending")).text();
    assert.ok(!editorQueue.includes(actor.user.id) && !editorQueue.includes("authorHref"));
    assert.equal(queue.items[0].authorHref, "/admin/users/site/" + actor.user.id);
    const reasons = "/admin/api/reports?mode=pending&comment=" + comment.id;
    const firstReasons = await get(reasons);
    assert.equal(firstReasons.items.length,10);
    assert.equal((await get(reasons + "&cursor=" + firstReasons.nextCursor)).items.length,2);
    await page.goto(origin + "/admin/reports?tab=reports");
    const triage = page.locator(".admin-triage");
    await triage.waitFor();
    assert.equal(await triage.getByLabel("处理结果").inputValue(), "");
    assert.equal(await triage.locator("li").count(), 3);
    await triage.getByRole("button", { name: "展开其余回执" }).click();
    assert.equal(await triage.locator("li").count(), 10);
    await triage.getByRole("button", { name: "更多举报原因" }).click();
    await triage.locator("li").nth(11).waitFor();
    assert.equal(await triage.locator("li").count(), 12);
    assert.equal(await page.locator('.admin-subnav [aria-current="page"] .admin-count').innerText(), "1");
    const key = randomUUID();
    const review = async (context: typeof a, requestKey = randomUUID()) => context.request.post(origin + "/admin/api/reports/" + comment.id, {
      headers: { origin, "idempotency-key": requestKey }, data: { action: "dismiss", reason:"已核对举报",groupVersion:queue.items[0].groupVersion } });
    assert.equal((await review(a,key)).status(),200);
    assert.equal((await review(a,key)).status(),200);
    assert.equal((await review(b)).status(),409);
    assert.equal((await get("/admin/api/reports?mode=pending")).items.length,0);
    assert.equal((await get("/admin/api/reports?mode=recent")).items.length,1);
    console.log("PASS grouped receipts 10 + 2, second staff decision gets 409, pending and recent queues agree");
    const [run] = await db.insert(repositorySyncRun).values({ jobId:randomUUID(),attempt:1,trigger:"manual",status:"queued" }).returning();
    await page.goto(origin + "/admin/tasks/" + run.id);
    await page.getByRole("heading",{name:"执行详情"}).waitFor();
    let reads = 0;
    page.on("request",(r: { url(): string }) => { if (r.url().endsWith("/api/tasks/repository-sync/" + run.id)) reads++; });
    const background = await a.newPage();
    await background.goto("about:blank");
    // Headless Chromium can keep all test tabs visible. Send the same visibility
    // transition as a background tab and let the actual polling timer run.
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    });
    const hiddenReads = reads;
    await new Promise(resolve => setTimeout(resolve,5500));
    assert.equal(reads,hiddenReads);
    await db.update(repositorySyncRun).set({status:"running", requests:5, startedAt:new Date()}).where(eq(repositorySyncRun.id,run.id));
    await page.bringToFront();
    await page.evaluate(() => {
      Reflect.deleteProperty(document,"visibilityState");
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    });
    await page.getByText("5（含 HTTP 重试）").waitFor({timeout:3000});
    await db.update(repositorySyncRun).set({status:"succeeded",requests:17,finishedAt:new Date()}).where(eq(repositorySyncRun.id,run.id));
    await page.getByText("17（含 HTTP 重试）").waitFor({timeout:15_000});
    const finalReads = reads;
    await new Promise(resolve => setTimeout(resolve,5500));
    assert.ok(finalReads >= 1);
    assert.equal(reads,finalReads);
    assert.deepEqual(errors,[]);
    console.log("PASS task polls to terminal state and stops issuing requests");
  } finally {
    await browser.close();
    await Promise.all([closeAdminDatabase(),closeCatalogDatabase(),closeDatabase()]);
  }
}
accept().catch(error => { console.error(error); process.exitCode=1; });
