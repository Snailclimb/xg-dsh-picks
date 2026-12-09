import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { assertTestEnvironment, makeTestUser, testSessions } from "./test-sessions";
import { closeDatabase, database } from "../../src/server/community/db";
import { comments, contributions, feedback } from "../../src/server/community/schema";

type HeldRoute = {
  request(): { url(): string };
  fetch(): Promise<{ status(): number }>;
  fulfill(options: { response: { status(): number } }): Promise<void>;
  continue(): Promise<void>;
};

async function accept() {
  const origin = assertTestEnvironment();
  assert.equal(process.env.DSH_TEST_DB_MANAGED, "1");
  const { chromium } = await import(pathToFileURL(process.env.DSH_PLAYWRIGHT_MODULE!).href);
  const browser = await chromium.launch({ channel: "chrome" });
  const auth = await testSessions();
  const owner = await makeTestUser(auth, "同步验收");
  const other = await makeTestUser(auth, "另一位讨论者");
  const pluginId = "featherhunter-dsh-prompt";
  try {
    const context = await browser.newContext();
    const cookie = owner.login.headers.get("cookie")!.split(";")[0];
    const split = cookie.indexOf("=");
    await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: origin }]);
    const reader = await context.newPage();
    const writer = await context.newPage();
    const issue = "跨标签页提交的求助记录";
    await reader.goto(origin + "/support");
    await reader.getByText("还没有反馈或求助记录。").waitFor();
    await writer.goto(origin + "/support");
    await writer.getByLabel("说明",{exact:true}).fill(issue);
    await writer.getByRole("button",{name:"提交申请"}).click();
    await reader.getByText(issue,{exact:true}).waitFor();
    console.log("PASS submitting support in a second tab updates the open history");
    const rows = await database().insert(feedback).values(Array.from({length:23},(_,i) => ({
      userId: owner.user.id,kind:"correction" as const,pluginId,status:"resolved" as const,note:"已处理",operator:"测试",
      handledAt: new Date(),input:{kind:"correction" as const,pluginId,issue:"已处理的纠错 "+i,evidence:"参考资料"},
      submissionKey:randomUUID(),submissionHash:"e".repeat(64),
    }))).returning({ id: feedback.id });
    await database().insert(contributions).values(rows.map(row => ({ feedbackId:row.id,pluginId,kind:"correction" as const,evidence:"测试用采纳依据" })));
    let reads = 0;
    reader.on("request",(r: { url(): string }) => { if (new URL(r.url()).pathname === "/api/account/contributions") reads++; });
    await reader.goto(origin + "/account?tab=contributions");
    const entries = reader.locator("article.account-row");
    await entries.nth(19).waitFor();
    await reader.route("**/api/account/contributions?cursor=*", (route: {fulfill(init: object): Promise<void>}) =>
      route.fulfill({ status:503, contentType:"application/json",body: JSON.stringify({error:"UNAVAILABLE"}) }), {times:1});
    await reader.getByRole("button",{name:"加载更多"}).click();
    await reader.getByRole("button",{name:"重试"}).waitFor();
    assert.equal(await entries.count(),20);
    await reader.getByRole("button",{name:"重试"}).click();
    await entries.nth(22).waitFor();
    await entries.last().getByRole("link").click();
    await reader.waitForURL("**/plugins/" + pluginId);
    await reader.goBack();
    await entries.nth(22).waitFor();
    assert.equal(reads,3);
    console.log("PASS 23 contributions survive a detail round trip after retrying just the failed cursor");
    const seed = await database().insert(comments).values(Array.from({length:20},(_,i) => ({
      userId:other.user.id,pluginId,status:"visible" as const,body:"批量点赞验收 "+i,submissionKey:randomUUID(),submissionHash:"f".repeat(64),
    }))).returning({id:comments.id});
    const id = seed[0].id;
    const counts: URL[] = [];
    let individual = 0;
    reader.on("request",(r: { url(): string; method(): string }) => {
      const url = new URL(r.url());
      if (r.method() === "GET" && url.pathname === "/api/comments/engagement") counts.push(url);
      if (r.method() === "GET" && /^\/api\/comments\/[^/]+\/engagement$/.test(url.pathname)) individual++;
    });
    await reader.goto(origin + "/plugins/" + pluginId);
    const like = reader.locator("#comment-" + id).getByRole("button",{name:/点赞|已赞/});
    await like.waitFor();
    await reader.waitForFunction(() => [...document.querySelectorAll<HTMLButtonElement>("button.comment-like-action")].filter(button => !button.disabled).length >= 20);
    assert.equal(individual,0);
    assert.ok(counts.some(url => url.searchParams.getAll("comment").length > 1));
    assert.ok(counts.length < 20);
    assert.ok(counts.every(url => url.href.length <= 4096));
    await writer.goto(origin + "/plugins/" + pluginId);
    await writer.locator("#comment-" + id).getByRole("button",{name:/点赞/}).click();
    await reader.locator("#comment-" + id).getByRole("button",{name:"已赞 1"}).waitFor();
    console.log("PASS 20 comment controls batch their reads and share a like between tabs");
    await writer.locator("#comment-" + id).getByRole("button",{name:/已赞/}).click();
    await reader.locator("#comment-" + id).getByRole("button",{name:"点赞 0"}).waitFor();
    // Hold the actual pre-write responses for both the public and the account query.
    const batchPattern = "**/api/comments/engagement?*";
    const staleReads = Promise.withResolvers<void>();
    const releaseReads = Promise.withResolvers<void>();
    let held = 0;
    await reader.route(batchPattern, async (route: HeldRoute) => {
      if (held >= 2 || !new URL(route.request().url()).searchParams.getAll("comment").includes(id)) return route.continue();
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      if (++held === 2) staleReads.resolve();
      await releaseReads.promise;
      await route.fulfill({ response });
    });
    await reader.reload({ waitUntil: "domcontentloaded" });
    await staleReads.promise;
    const writerButton = writer.locator("#comment-" + id).getByRole("button", { name: /点赞|已赞/ });
    await writerButton.click();
    // The committed state must reach the reader even while both old responses are held.
    try {
      await like.filter({ hasText: "已赞 1" }).waitFor();
    } finally {
      releaseReads.resolve();
    }
    await reader.unrouteAll({ behavior: "wait" });
    assert.equal(await like.innerText(), "已赞 1");
    console.log("PASS a like supersedes both slow first reads in the other tab");

    const committed = Promise.withResolvers<void>();
    const releaseWrite = Promise.withResolvers<void>();
    await writer.route("**/api/comments/" + id + "/engagement", async (route: HeldRoute) => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      committed.resolve();
      await releaseWrite.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    await writerButton.click();
    await committed.promise;
    try {
      await writer.locator("a.brand[href='/']").first().click();
      await writer.waitForURL(origin + "/");
      await writerButton.waitFor({ state: "detached" });
    } finally {
      releaseWrite.resolve();
    }
    await like.filter({ hasText: "点赞 0" }).waitFor();
    await writer.goBack();
    await writerButton.filter({ hasText: "点赞 0" }).waitFor();
    console.log("PASS navigating away during an unlike updates the reader and the returning writer");
    await reader.goto(origin + "/support");
    await reader.getByText("还没有举报记录。").waitFor();
    const item = writer.locator("#comment-" + id);
    await item.getByRole("button",{name:"举报",exact:true}).click();
    await item.getByLabel("举报原因").selectOption("spam");
    await item.getByRole("button",{name:"提交举报"}).click();
    await reader.getByText(new RegExp("评论举报 · "+pluginId)).waitFor();
    console.log("PASS withdrawing a like and reporting a comment update their open readers");
    await reader.goto(origin + "/?q=dsh-prompt");
    const card = reader.locator('#plugins [data-plugin="' + pluginId + '"]');
    await card.waitFor();
    const reviews = writer.getByRole("region",{name:"社区评分"});
    await reviews.getByRole("button",{name:"4 星",exact:true}).click();
    await reviews.getByText("我的评分（4 星）",{exact:true}).waitFor();
    await card.getByText("4.0",{exact:true}).waitFor();
    await reviews.getByRole("button",{name:"3 星",exact:true}).click();
    await reviews.getByText("我的评分（3 星）",{exact:true}).waitFor();
    await card.getByText("3.0",{exact:true}).waitFor();
    await reviews.getByRole("button",{name:"撤销评分"}).click();
    await reviews.getByText("我的评分",{exact:true}).waitFor();
    await card.locator(".plugin-score").waitFor({state:"detached"});
    console.log("PASS saving, changing and withdrawing a rating update the other tab");
  } finally {
    await browser.close();
    await auth.deleteUser(owner.user.id);
    await auth.deleteUser(other.user.id);
    await closeDatabase();
  }
}
accept().catch(error => { console.error(error); process.exitCode=1; });
