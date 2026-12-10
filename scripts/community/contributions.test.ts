import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { hashPassword } from "better-auth/crypto";
import { eq, inArray } from "drizzle-orm";
import { closeCatalogDatabase } from "../../src/server/catalog/db";
import { readPublicCatalog } from "../../src/server/catalog/public-runtime";
import { adminAccount, adminAuditLog, adminUser } from "../../src/server/admin/schema";
import { closeDatabase, database } from "../../src/server/community/db";
import { getFeedback, handleFeedback } from "../../src/server/community/feedback";
import { approveFixtureComment, assertTestEnvironment, makeTestUser, testSessions } from "./test-sessions";

const origin = assertTestEnvironment();
const prompt = "featherhunter-dsh-prompt";
const evidence = "验收用的私有采纳依据";
const contributorsPath = "/api/account/contributions";
const feedbackPath = (id: string) => "/admin/api/feedback/" + id;

async function request(path: string, options: { cookie?: string | null; body?: unknown; key?: string; site?: string; account?: string } = {}) {
  const { cookie, body, key, site, account } = options;
  const headers = new Headers();
  if (cookie) headers.set("Cookie", cookie);
  if (account) headers.set("X-Account-Id", account);
  if (body !== undefined) {
    headers.set("Content-Type", "application/json");
    headers.set("Origin", site ?? origin);
  }
  if (key) headers.set("Idempotency-Key", key);
  const response = await fetch(origin + path, {
    method: body === undefined ? "GET" : "POST",
    headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = response.headers.get("content-type")?.includes("application/json") ? await response.json() : await response.text();
  return { response, status: response.status, data };
}

test("explicit acceptances drive private history, public badges and independently audited senior review", async () => {
  const auth = await testSessions();
  const a = await makeTestUser(auth, "贡献验收甲");
  const b = await makeTestUser(auth, "贡献验收乙");
  const aCookie = a.login.headers.get("cookie");
  const bCookie = b.login.headers.get("cookie");
  const staffIds: string[] = [];

  async function staffCookie(role: "admin" | "editor") {
    const username = role + "." + randomBytes(6).toString("hex");
    const password = randomBytes(20).toString("hex");
    const [staff] = await database().insert(adminUser).values({
      role, name: username, username, email: username + "@example.test",
    }).returning({ id: adminUser.id });
    staffIds.push(staff.id);
    await database().insert(adminAccount).values({
      userId: staff.id, providerId: "credential", accountId: staff.id, password: await hashPassword(password),
    });
    const login = await request("/admin/api/auth/login", { body: { username, password } });
    assert.equal(login.status, 200, JSON.stringify(login.data));
    return login.response.headers.getSetCookie().find(value => value.startsWith("dsh-admin.session_token="))!.split(";")[0];
  }

  async function submit(body: unknown, person = a) {
    const result = await request("/api/feedback", {
      body, cookie: person.login.headers.get("cookie"), account: person.user.id, key: randomUUID(),
    });
    assert.equal(result.status, 201, JSON.stringify(result.data));
    return result.data.id as string;
  }

  async function level(expected: number) {
    const session = await request("/api/account/session", { cookie: aCookie });
    assert.equal(session.status, 200, JSON.stringify(session.data));
    assert.equal(session.data.viewer.contributionLevel, expected);
  }

  try {
    const editor = await staffCookie("editor");
    const admin = await staffCookie("admin");
    const seniorPath = "/admin/api/site-users/" + a.user.id + "/contribution";
    const accept = (id: string, kind: string, pluginId: string, key = randomUUID()) => request(feedbackPath(id), {
      cookie: editor, key, body: { action: "accept", kind, pluginId, reason: evidence },
    });
    const confirm = (cookie: string, action: string) => request(seniorPath, { cookie, key: randomUUID(), body: { action, reason: evidence } });

    await level(1);
    assert.equal((await request(contributorsPath)).status, 401);
    assert.equal((await request(contributorsPath, { cookie: bCookie, account: a.user.id })).status, 409);
    assert.equal((await request(contributorsPath + "?cursor=bad", { cookie: aCookie })).status, 400);
    assert.equal((await confirm(editor, "confirm")).status, 403);
    assert.equal((await confirm(admin, "confirm")).status, 422);

    const root = await request("/api/plugins/" + prompt + "/comments", {
      cookie: aCookie, key: randomUUID(), body: { body: "贡献徽章对照评论" },
    });
    assert.equal(root.status, 201, JSON.stringify(root.data));
    await approveFixtureComment(root.data.id);

    const catalog = await readPublicCatalog();
    const [first, second] = catalog.publicPlugins
      .filter(plugin => plugin.id !== prompt)
      .map(plugin => catalog.publicSuiteMembers(plugin.id))
      .find(members => members.length >= 2) ?? [];
    assert.ok(first && second);
    const correction = { kind: "correction", pluginId: first.id, issue: "核对命令", evidence: "旧版命令参考" };
    const one = await submit(correction);
    await handleFeedback(one, "resolved", "cli-fixture", "既有处理说明");
    await level(1);
    const review = { action: "accept", kind: "correction", pluginId: first.id, reason: evidence };
    assert.equal((await request(feedbackPath(one), { cookie: aCookie, key: randomUUID(), body: review })).status, 401);
    assert.equal((await request(feedbackPath(one), {
      cookie: editor, key: randomUUID(), body: review, site: "https://example.test",
    })).status, 403);
    assert.equal((await accept(one, "correction", prompt)).status, 422);

    const key = randomUUID();
    const concurrent = await Promise.all([
      accept(one, "correction", first.id, key), accept(one, "correction", first.id, key),
    ]);
    assert.deepEqual(concurrent.map(result => result.status), [200, 200]);
    assert.equal((await accept(one, "correction", first.id)).status, 409);
    assert.equal((await getFeedback(one)).note, "既有处理说明");
    await level(2);

    const filter = "?contributor=" + a.user.id;
    assert.equal((await request("/admin/api/feedback" + filter, { cookie: editor })).status, 403);
    const denied = await request("/admin/feedback" + filter, { cookie: editor });
    assert.match(denied.data, /没有访问权限/);
    assert.doesNotMatch(denied.data, /返回用户详情|该用户已采纳的贡献/);
    const accepted = await request("/admin/api/feedback" + filter, { cookie: admin });
    assert.equal(accepted.status, 200);
    assert.equal(accepted.data.status, "resolved");
    assert.deepEqual(accepted.data.items.map((row: { id: string }) => row.id), [one]);
    assert.match((await request("/admin/feedback" + filter, { cookie: admin })).data, /返回用户详情/);
    const detail = await request("/admin/feedback/" + one, { cookie: editor });
    assert.match(detail.data, /既有处理说明/);
    assert.ok(!detail.data.includes(a.user.id) && !detail.data.includes(a.user.email));
    assert.ok(!detail.data.includes("/admin/users/site/"));
    assert.ok((await request("/admin/feedback/" + one, { cookie: admin })).data.includes("/admin/users/site/" + a.user.id));

    const repeated = await submit(correction);
    assert.equal((await accept(repeated, "correction", first.id)).status, 409);
    const two = await submit({ ...correction, pluginId: second.id, issue: "复现错误" });
    const three = await submit({ ...correction, issue: "记录特定版本的用法" });
    assert.equal((await accept(two, "problem_report", second.id)).status, 200);
    assert.equal((await accept(three, "usage_experience", first.id)).status, 200);
    await level(2); // Three accepted reports for the same suite count as one plugin.

    const proposal = { kind: "submission", repositoryUrl: "featherhunter/dsh-prompt" };
    const four = await submit(proposal);
    assert.equal((await accept(four, "submission", second.id)).status, 422);
    assert.equal((await accept(four, "submission", prompt)).status, 200);
    await level(3);

    const otherProposal = await submit(proposal, b);
    assert.equal((await accept(otherProposal, "submission", prompt)).status, 409);
    const absent = await submit({ ...proposal, repositoryUrl: "example/not-published" }, b);
    assert.equal((await accept(absent, "submission", prompt)).status, 422);
    assert.equal((await request(feedbackPath(absent), {
      cookie: editor, key: randomUUID(), body: { action: "reject", reason: "未收录" },
    })).status, 200);

    const history = await request(contributorsPath, { cookie: aCookie });
    assert.equal(history.status, 200);
    assert.match(history.response.headers.get("cache-control")!, /private, no-store/);
    assert.equal(history.data.rows.length, 4);
    assert.deepEqual(new Set(history.data.rows.map((row: { id: string }) => row.id)), new Set([one, two, three, four]));
    assert.ok(!JSON.stringify(history.data).includes(evidence));
    assert.deepEqual((await request(contributorsPath, { cookie: bCookie })).data.rows, []);

    assert.equal((await confirm(admin, "confirm")).status, 200);
    await level(4);
    const publicFeed = await request("/api/plugins/" + prompt + "/community");
    assert.equal(publicFeed.status, 200, JSON.stringify(publicFeed.data));
    assert.equal(publicFeed.data.comments.find((comment: { id: string }) => comment.id === root.data.id).author.contributionLevel, 4);
    assert.ok(!JSON.stringify(publicFeed.data).includes(evidence));
    assert.ok(!JSON.stringify(publicFeed.data).includes(a.user.id));
    assert.equal((await confirm(aCookie!, "revoke")).status, 401);
    assert.equal((await confirm(admin, "revoke")).status, 200);
    await level(3);
    const actions = await database().select({ action: adminAuditLog.action }).from(adminAuditLog)
      .where(inArray(adminAuditLog.actorId, staffIds));
    assert.equal(actions.filter(row => row.action === "feedback.accept").length, 4);
    assert.equal(actions.filter(row => row.action === "contribution.senior.confirm").length, 1);
    assert.equal(actions.filter(row => row.action === "contribution.senior.revoke").length, 1);

    const otherSubmissions = [
      { ...correction, issue: "另一个有依据的问题" },
      { ...correction, pluginId: prompt, issue: "核对当前版本" },
      { ...correction, pluginId: prompt, issue: "核对当前费用" },
    ];
    for (const [index, submission] of otherSubmissions.entries()) {
      const id = await submit(submission, b);
      assert.equal((await accept(id, "correction", submission.pluginId)).status, 200);
      assert.equal((await request("/api/account/session", { cookie: bCookie })).data.viewer.contributionLevel, index === 2 ? 3 : 2);
    }
  } finally {
    await auth.deleteUser(a.user.id);
    await auth.deleteUser(b.user.id);
    for (const id of staffIds) await database().delete(adminUser).where(eq(adminUser.id, id));
    await Promise.all([closeDatabase(), closeCatalogDatabase()]);
  }
});
