// Exercise real quick-publish mutations against a managed database-mode public catalog.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { checkEditorial, compileCatalog } from "../data/catalog";
import { publicationEligibilityProblems } from "../data/publication-eligibility";
import type { Observations } from "../data/schema";
import { checkDirectoryGroups } from "../data/groups";
import { groupPluginIds } from "../../src/lib/directory";
import groupData from "../../content/plugins/groups.json";
import type { DirectoryGroup } from "../../src/data/catalog-types";
import editorial from "../../content/plugins/editorial.json";
import reviews from "../../data/candidates/reviews.json";
import observations from "../../data/observations/snapshot.json";
import { assertTestEnvironment, makeTestUser, testSessions } from "../community/test-sessions";
import { closeDatabase, database } from "../../src/server/community/db";
import { comments, feedback } from "../../src/server/community/schema";
import { initializeFirstAdmin } from "../../src/server/admin/staff";
import { closeAdminDatabase } from "../../src/server/admin/db";
import { catalogDatabase, closeCatalogDatabase } from "../../src/server/catalog/db";
import { catalogCandidate, catalogObservation, catalogPlugin, catalogRelease, catalogReleaseState, type ReleaseInputPackage } from "../../src/server/catalog/schema";
import { pluginIconKey } from "../../src/data/plugin-icons";
import { materializeIconFor } from "../../src/server/catalog/materialize";
import { dataVersion } from "../../src/server/preview-version";

async function accept() {
  const origin = assertTestEnvironment();
  assert.equal(process.env.DSH_TEST_DB_MANAGED,"1");
  assert.equal(process.env.PUBLIC_CATALOG_MODE,"db");
  assert.equal(process.env.PUBLIC_REPOSITORY_METRICS_ENABLED,"1");
  const { chromium } = await import(pathToFileURL(process.env.DSH_PLAYWRIGHT_MODULE!).href);
  const browser = await chromium.launch({channel:"chrome"});
  try {
    const db = catalogDatabase();
    const credentials = {username:"catalog-staff",password:randomUUID()};
    assert.ok((await initializeFirstAdmin({...credentials,displayName:"目录验收",role:"admin"})).ok);
    const context = await browser.newContext();
    assert.equal((await context.request.post(origin+"/admin/api/auth/login",{headers:{origin},data:credentials})).status(),200);
    const page = await context.newPage();
    const actor = await makeTestUser(await testSessions(), "首次发布前的用户");
    const pluginId = "featherhunter-dsh-prompt";
    const [report] = await database().insert(feedback).values({ userId: actor.user.id, kind: "correction", pluginId,
      input: { kind: "correction", pluginId, issue: "首次发布前的纠错", evidence: "验收依据" },
      submissionKey: randomUUID(), submissionHash: "d".repeat(64) }).returning({ id: feedback.id });
    await database().insert(comments).values({ userId: actor.user.id, pluginId, body: "首次发布前的待审评论",
      status: "pending", submissionKey: randomUUID(), submissionHash: "e".repeat(64) });
    const pendingFeedback = await context.request.get(origin + "/admin/api/feedback");
    assert.equal(pendingFeedback.status(), 200);
    assert.equal((await pendingFeedback.json()).items[0].subject, pluginId);
    await page.goto(origin + "/admin/feedback/" + report.id);
    await page.getByText("首次发布前的纠错", { exact: true }).waitFor();
    await page.getByLabel("处理结果").selectOption("resolve");
    await page.getByLabel(/处理说明/).fill("已核对");
    const saved = page.waitForResponse("**/admin/api/feedback/" + report.id);
    await page.getByRole("button", { name: "保存处理结果" }).click();
    assert.equal((await saved).status(), 200);
    const moderation = await context.request.get(origin + "/admin/api/reports?mode=comments");
    assert.equal(moderation.status(), 200);
    const [pending] = (await moderation.json()).items;
    assert.equal(pending.pluginName, pluginId);
    assert.equal(pending.href, null);
    await page.goto(origin + "/admin/reports");
    await page.getByText("首次发布前的待审评论", { exact: true }).waitFor();
    console.log("PASS staff can read moderation and resolve feedback before the first public release");
    const snapshot = observations as Observations;
    const checked = checkEditorial(editorial,reviews);
    const approved = checked.entries.filter(entry => entry.publicationStatus === "published" && !publicationEligibilityProblems([entry],snapshot).length);
    const ids = new Set(approved.map(row => row.id));
    const groups = checkDirectoryGroups((groupData as DirectoryGroup[]).filter(group => groupPluginIds(group).every(id => ids.has(id))), approved);
    const decisions = checked.reviews.filter(row => row.pluginId && ids.has(row.pluginId));
    const at = new Date().toISOString();
    const compiled = compileCatalog(approved, decisions, snapshot, at);
    const icons = { iconByPlugin: Object.fromEntries(compiled.plugins.map(plugin => [plugin.id,pluginIconKey(plugin)])), authorLogos:{} };
    const fingerprint = dataVersion(compiled.plugins, groups, compiled.plugins.map(row => materializeIconFor(row,icons)));
    const pkg: ReleaseInputPackage = { schemaVersion:1, generatedAt: at, sourceCommit: "a".repeat(40), dataFingerprint:fingerprint,
      baselineReleaseId:null, editorial:approved, reviews:decisions, groups, icons, assets:{}, selected:{ pluginRevisionIds:[],groupRevisionIds:[] },
      observation:{id:randomUUID(),snapshot},publicPluginsJson:JSON.stringify(compiled.plugins),affectedPluginIds:[] };
    await db.insert(catalogRelease).values({ id:"fixture", sourceCommit:pkg.sourceCommit,dataFingerprint:fingerprint,status:"succeeded",inputPackage:pkg });
    await db.insert(catalogReleaseState).values({activeReleaseId:"fixture"});
    await db.insert(catalogCandidate).values(decisions.filter(d => d.status === "approved").map(d => ({
      candidateId: d.candidateId, identity: d.identity, status: "approved" as const, pluginId: d.pluginId,
    })));
    await db.insert(catalogPlugin).values(approved.map(({id}) => ({id})));
    await page.goto(origin+"/admin/plugins?sort=stars");
    const cards = page.locator("#admin-plugin-grid article");
    const more = page.getByRole("button",{name:"加载更多",exact:true});
    await more.click();
    await cards.nth(47).waitFor();
    const changedId = await cards.nth(47).getAttribute("data-plugin");
    const promoted = approved.find(row => row.id === changedId)!;
    const updated = structuredClone(snapshot);
    const sample = updated.repositories[String(promoted.mapping.repoId)].repository!;
    sample.value!.stars = 98765432;
    sample.lastSuccessAt = sample.fetchedAt = new Date().toISOString();
    await db.insert(catalogObservation).values({runId:"changed",fingerprint:"b".repeat(64),snapshot:updated,capturedAt:new Date()});
    const staleResponse = page.waitForResponse((r: {url():string;status():number}) => r.url().includes("view=cards") && r.status() === 409);
    await more.click();
    await staleResponse;
    await page.waitForFunction(() => document.querySelectorAll("#admin-plugin-grid article").length === 48 &&
      [...document.querySelectorAll<HTMLButtonElement>("button")].some(b => b.textContent === "加载更多" && !b.disabled));
    await cards.first().getByText("98,765,432", {exact:true}).waitFor();
    await more.click();
    await cards.nth(71).waitFor();
    await more.click();
    await cards.nth(approved.length-1).waitFor();
    const displayed: string[] = await cards.evaluateAll((nodes: HTMLElement[]) => nodes.map(node => node.dataset.plugin!));
    const grouped = new Set(groups.flatMap(groupPluginIds));
    const selected = [displayed.slice(48,72),displayed.slice(72)].map(batch => batch.find(id => !grouped.has(id)));
    assert.ok(selected.every(Boolean));
    for (const id of selected) await page.locator('[data-plugin="'+id+'"]').getByRole("checkbox").check();
    await page.getByRole("button",{name:"批量下架",exact:true}).click();
    const response = page.waitForResponse((r: {url():string}) => r.url().endsWith("/admin/api/plugins/bulk"));
    await page.getByRole("dialog").getByRole("button",{name:"确认批量下架"}).click();
    const result = await response;
    assert.equal(result.status(),200,await result.text());
    await page.getByText("已显示 "+(approved.length-2)+" / "+(approved.length-2)+" 个插件",{exact:true}).waitFor();
    for (const id of selected) assert.equal(await page.locator('[data-plugin="'+id+'"]').count(),0);
    assert.equal(new URL(page.url()).searchParams.get("page"),"4");
    console.log("PASS observation change refreshes two pages, bulk unpublishes rows from batches 3 and 4, four-page total is correct");
  } finally {
    await browser.close();
    await Promise.all([closeCatalogDatabase(),closeAdminDatabase(),closeDatabase()]);
  }
}
accept().catch(error => { console.error(error);process.exitCode=1; });
