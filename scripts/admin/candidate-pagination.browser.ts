// Run with CATALOG_EDIT_MODE=db and DSH_PLAYWRIGHT_MODULE via test:db -- --preview.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { pathToFileURL } from "node:url";
import { inArray } from "drizzle-orm";
import { closeAdminDatabase } from "../../src/server/admin/db";
import { initializeFirstAdmin } from "../../src/server/admin/staff";
import { catalogDatabase, closeCatalogDatabase } from "../../src/server/catalog/db";
import { catalogCandidate, catalogRelease, catalogReleaseState, type ReleaseInputPackage } from "../../src/server/catalog/schema";

async function accept() {
  const origin = new URL(process.env.ADMIN_ACCEPTANCE_ORIGIN!);
  const database = new URL(process.env.DATABASE_URL!);
  assert.equal(process.env.DSH_TEST_DB_MANAGED, "1");
  assert.equal(process.env.CATALOG_EDIT_MODE, "db");
  assert.equal(database.hostname, "127.0.0.1");
  assert.equal(database.pathname, "/dsh_picks_test");
  assert.equal(origin.hostname, "127.0.0.1");
  assert.notEqual(origin.port, "3213");

  const { chromium } = await import(pathToFileURL(process.env.DSH_PLAYWRIGHT_MODULE!).href);
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const db = catalogDatabase();
    const username = "pagination-admin";
    const password = randomUUID();
    assert.ok((await initializeFirstAdmin({ username, password, displayName: "分页验收", role: "admin" })).ok);
    const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#567890" } }).webp().toBuffer();
    const now = new Date();
    const pkg: ReleaseInputPackage = {
      schemaVersion: 1, baselineReleaseId: null, generatedAt: now.toISOString(), sourceCommit: "a".repeat(40),
      dataFingerprint: "b".repeat(64), editorial: [], reviews: [], groups: [], icons: { iconByPlugin: {}, authorLogos: {} },
      assets: {}, affectedPluginIds: [], selected: { pluginRevisionIds: [], groupRevisionIds: [] },
      observation: { id: "fixture", snapshot: { schemaVersion: 1, repositories: {}, plugins: {}, candidateAvatars: {
        "pagination-owner": { path: `/author-avatars/pagination-owner-${createHash("sha256").update(bytes).digest("hex").slice(0, 12)}.webp`,
          sourceUrl: "https://github.com/pagination-owner.png?size=128", checkedAt: now.toISOString(), bytesBase64: bytes.toString("base64") },
      } } },
    };
    await db.insert(catalogRelease).values({ id: "fixture", sourceCommit: pkg.sourceCommit,
      dataFingerprint: pkg.dataFingerprint, status: "succeeded", inputPackage: pkg });
    await db.insert(catalogReleaseState).values({ activeReleaseId: "fixture" });
    const ids = Array.from({ length: 96 }, (_, i) => "review-fixture-" + String(i + 1).padStart(3, "0"));
    await db.insert(catalogCandidate).values([...ids, "excluded-by-search", "review-fixture-approved"].map((id, i) => ({
      candidateId: id, identity: { repoId: i + 1, repositoryUrl: "https://github.com/pagination-owner/" + id, subpath: "" },
      updatedAt: now, status: id.endsWith("approved") ? "approved" as const : "pending" as const,
    })));

    const context = await browser.newContext();
    const login = await context.request.post(new URL("/admin/api/auth/login", origin).href, {
      headers: { origin: origin.origin }, data: { username, password },
    });
    assert.equal(login.status(), 200);
    const page = await context.newPage();
    const errors: string[] = [];
    const batches: URL[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("request", (request: { url(): string }) => {
      const url = new URL(request.url());
      if (url.pathname === "/admin/api/candidates") batches.push(url);
    });

    const list = new URL("/admin/candidates?q=review-fixture&status=pending", origin);
    await page.goto(list.href);
    const cards = page.locator("#admin-candidate-grid article");
    const shown = (count: number) => page.getByText("已显示 " + count + " 个候选", { exact: true }).waitFor();
    await shown(24);
    const selectAll = page.getByRole("checkbox", { name: "全选已显示" });
    const isMixed = () => selectAll.evaluate((el: HTMLInputElement) => el.indeterminate);
    await cards.first().getByRole("checkbox").check();
    assert.equal(await isMixed(), true);
    await selectAll.click();
    assert.equal(await selectAll.isChecked(), true);
    assert.equal(await isMixed(), false);
    await selectAll.uncheck();
    assert.equal(await isMixed(), false);
    assert.equal(batches.length, 0);
    for (let batch = 2; batch <= 4; batch++) {
      await page.getByRole("button", { name: "加载更多" }).click();
      await shown(batch * 24);
      assert.equal(batches.length, batch - 1);
      const avatar = cards.nth((batch - 1) * 24).locator("img");
      await avatar.scrollIntoViewIfNeeded();
      await avatar.evaluate(async (img: HTMLImageElement) => { await img.decode(); });
      assert.equal(await avatar.getAttribute("src"), "data:image/webp;base64," + bytes.toString("base64"));
    }
    assert.equal(new Set(batches.map(url => url.searchParams.get("cursor"))).size, 3);
    assert.deepEqual(await cards.evaluateAll((nodes: HTMLElement[]) => nodes.map(n => n.id)), [...ids].reverse().map(id => "candidate-" + id));
    console.log("PASS 24 → 48 → 72 → 96, three cursor requests, all later batches decode the fixture avatar");

    const target = cards.nth(80);
    const targetId = await target.getAttribute("id");
    for (const method of ["back", "link"]) {
      await target.getByRole("link", { name: "去审核" }).click();
      const back = page.getByRole("link", { name: "返回候选列表" });
      await back.waitFor();
      if (method === "back") await page.goBack();
      else await back.click();
      await shown(96);
      const current = new URL(page.url());
      assert.equal(current.searchParams.get("q"), "review-fixture");
      assert.equal(current.searchParams.get("status"), "pending");
      assert.equal(current.searchParams.get("page"), "4");
      await page.waitForFunction((id: string) => {
        const rect = document.getElementById(id)?.getBoundingClientRect();
        return rect && rect.top < innerHeight && rect.bottom > 0;
      }, targetId);
    }
    console.log("PASS browser back and detail return link restore filters, four batches and the selected card in view");

    // Exercise writes immediately after native history updates as well as after a return.
    await page.goto(list.href);
    await shown(24);
    const more = page.getByRole("button", { name: "加载更多" });
    await page.route("**/admin/api/candidates?*", (route: { fulfill: (response: { status: number; contentType: string; body: string }) => Promise<void> }) => route.fulfill({ status: 503,
      contentType: "application/json", body: JSON.stringify({ error: "UNAVAILABLE" }) }), { times: 1 });
    await more.click();
    await page.getByRole("button", { name: "重试加载" }).click();
    await shown(48);
    await more.click();
    await shown(72);
    await more.click();
    await shown(96);
    const rejected = [ids[94], ids[3]];
    for (const id of rejected) await page.locator("#candidate-" + id).getByRole("checkbox").check();
    await page.getByRole("button", { name: "批量拒绝" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "确认拒绝" }).click();
    await shown(94);
    for (const id of rejected) assert.equal(await page.locator("#candidate-" + id).count(), 0);
    const records = await db.select({ status: catalogCandidate.status }).from(catalogCandidate).where(inArray(catalogCandidate.candidateId, rejected));
    assert.deepEqual(records.map(row => row.status), ["rejected", "rejected"]);
    assert.deepEqual(errors, []);
    console.log("PASS both rejected rows removed from the expanded list and persisted as rejected");
  } finally {
    await browser.close();
    await Promise.all([closeAdminDatabase(), closeCatalogDatabase()]);
  }
}

accept().catch(error => { console.error(error); process.exitCode = 1; });
