import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { and, eq, sql } from "drizzle-orm";
import { deleteRequestedAccount } from "./delete-account";
import { adminAuditLog, adminUser } from "../../src/server/admin/schema";
import { createStaff, initializeFirstAdmin } from "../../src/server/admin/staff";
import { closeAdminDatabase } from "../../src/server/admin/db";
import { closeDatabase, database } from "../../src/server/community/db";
import { handleFeedback } from "../../src/server/community/feedback";
import { comments, favorites, feedback, reports, user } from "../../src/server/community/schema";
import { assertTestEnvironment, makeTestUser, testSessions } from "./test-sessions";

const origin = assertTestEnvironment();
const slug = "featherhunter-dsh-prompt";
const feedbackPath = "/api/feedback";
type Person = Awaited<ReturnType<typeof makeTestUser>>;

function reviewGuardRejected(error: unknown) {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && "code" in cause && cause.code === "23514" && cause.message === "COMMENT_REVIEW_CONFLICT";
}

function api(path: string, who?: Person, input?: object, override?: string) {
  const headers = new Headers(input ? { Origin: origin, "Content-Type": "application/json", "Idempotency-Key": randomUUID() } : {});
  if (who) {
    headers.set("Cookie", who.login.headers.get("cookie")!);
    headers.set("X-Account-Id", override ?? who.user.id);
  }
  return fetch(origin + path, { method: input ? "POST" : "GET", headers, body: input ? JSON.stringify(input) : undefined });
}

after(async () => { await closeAdminDatabase(); await closeDatabase(); });

test("support, moderation and verified deletion keep private data scoped and preserve another user's reply", async () => {
  const auth = await testSessions();
  const a = await makeTestUser(auth, "上线测试甲");
  const b = await makeTestUser(auth, "上线测试乙");
  const db = database();
  const username = "mvp-" + randomUUID().slice(0, 8);
  const password = randomUUID();
  const staffInput = { username, displayName: "隔离管理员", password, role: "admin" as const };
  const initialized = await initializeFirstAdmin(staffInput);
  const staff = !initialized.ok && initialized.code === "ALREADY_INITIALIZED" ? await createStaff(staffInput) : initialized;
  if (!staff.ok) throw new Error(staff.code);
  const login = await fetch(origin + "/admin/api/auth/login", { method: "POST", headers: {
    Origin: origin, "Content-Type": "application/json",
  }, body: JSON.stringify({ username, password }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie().find(value => value.startsWith("dsh-admin.session_token="))!.split(";")[0];
  const staffPost = (path: string, input: object, site = origin) => fetch(origin + path, { method: "POST", headers: {
    Origin: site, "Content-Type": "application/json", "Idempotency-Key": randomUUID(), Cookie: cookie,
  }, body: JSON.stringify(input) });
  let root: string | undefined;
  try {
    // A pre-review build omits status when inserting. The new schema must
    // still accept its write while continuing to guard pending reviews.
    const oldInsert = await db.execute<{ id: string; status: string }>(sql`
      insert into community_comment (plugin_id, user_id, body, submission_key, submission_hash)
      values (${slug}, ${a.user.id}, '回退版本合成评论', ${randomUUID()}, ${"a".repeat(64)})
      returning id, status
    `);
    assert.equal(oldInsert.rows[0].status, "visible");
    await db.delete(comments).where(eq(comments.id, oldInsert.rows[0].id));

    const support = { kind: "support", topic: "help", issue: "合成求助内容" };
    assert.equal((await api(feedbackPath, undefined, support)).status, 401);
    const help = await api(feedbackPath, a, support);
    assert.equal(help.status, 201);
    const { id } = await help.json();
    assert.equal((await api(feedbackPath, b, undefined, a.user.id)).status, 409);
    assert.equal((await (await api(feedbackPath, b)).json()).items.length, 0);
    assert.equal((await staffPost("/admin/api/feedback/" + id, { action: "resolve", reason: "已核对合成求助" })).status, 200);
    const own = await api(feedbackPath, a);
    assert.match(own.headers.get("Cache-Control") ?? "", /private, no-store/);
    const entry = (await own.json()).items.find((item: { id: string }) => item.id === id);
    assert.equal(entry.status, "resolved");
    assert.equal(entry.note, "已核对合成求助");

    const maintenance = await api(feedbackPath, a, { ...support, issue: "应急 CLI 反馈" });
    assert.equal(maintenance.status, 201);
    const { id: maintenanceId } = await maintenance.json();
    await handleFeedback(maintenanceId, "resolved", username, "仅供后台查看的合成备注");
    const history = await (await api(feedbackPath, a)).json();
    const maintenanceEntry = history.items.find((item: { id: string }) => item.id === maintenanceId);
    assert.equal(maintenanceEntry.status, "resolved");
    assert.equal(maintenanceEntry.note, null);

    const post = await api("/api/plugins/" + slug + "/comments", a, { body: "合成原评论" });
    assert.equal(post.status, 201);
    root = (await post.json()).id;
    assert.ok(root);
    const moderation = "/admin/api/reports/" + root;
    const review = { action: "approve", revision: 1 };
    const discussion = "/api/comments/" + root + "/discussion";
    assert.equal((await api(discussion)).status, 404);
    for (const status of ["hidden", "visible"] as const) {
      await assert.rejects(db.update(comments).set({ status }).where(eq(comments.id, root)), reviewGuardRejected);
    }
    assert.equal((await api(moderation, a, review)).status, 401);
    assert.equal((await staffPost(moderation, review, "https://example.test")).status, 403);
    assert.equal((await staffPost(moderation, { ...review, revision: 2 })).status, 409);
    assert.equal((await staffPost(moderation, { action: "restore", reason: "不能跳过审核" })).status, 409);
    const queue = await fetch(origin + "/admin/reports", { headers: { Cookie: cookie } });
    assert.equal(queue.status, 200);
    assert.match(await queue.text(), /合成原评论/);
    const decisions = await Promise.all([staffPost(moderation, review), staffPost(moderation, review)]);
    assert.deepEqual(decisions.map(item => item.status).sort(), [200, 409]);
    assert.equal((await api(discussion)).status, 200);
    assert.equal((await db.select().from(adminAuditLog).where(and(eq(adminAuditLog.action, "comment.approve"),
      eq(adminAuditLog.targetId, root), eq(adminAuditLog.actorId, staff.id)))).length, 1);

    const reply = await api("/api/plugins/" + slug + "/comments", b, { body: "应保留的合成回复", replyToId: root });
    assert.equal(reply.status, 201);
    const replyId = (await reply.json()).id;
    assert.equal((await api("/api/comments/" + replyId + "/discussion")).status, 404);
    const inbox = () => api("/api/account/notifications", a).then(response => response.json());
    assert.ok(!(await inbox()).rows.some((row: { id: string }) => row.id === "comment:" + replyId));
    assert.equal((await staffPost("/admin/api/reports/" + replyId, review)).status, 200);
    assert.ok((await inbox()).rows.some((row: { id: string }) => row.id === "comment:" + replyId));

    const rejected = await api("/api/plugins/" + slug + "/comments", b, { body: "不予公开的合成回复", replyToId: root });
    assert.equal(rejected.status, 201);
    const rejectedId = (await rejected.json()).id;
    const rejectPath = "/admin/api/reports/" + rejectedId;
    assert.equal((await staffPost(rejectPath, { ...review, action: "reject" })).status, 200);
    await assert.rejects(db.update(comments).set({ status: "visible" }).where(eq(comments.id, rejectedId)), reviewGuardRejected);
    assert.equal((await staffPost(rejectPath, { action: "restore", reason: "不能恢复未通过的内容" })).status, 409);
    assert.equal((await api("/api/comments/" + rejectedId + "/discussion")).status, 404);
    const privateActivity = await api("/api/account/activity?tab=comments", b);
    assert.equal((await privateActivity.json()).rows.find((row: { id: string }) => row.id === rejectedId).status, "rejected");
    await db.delete(comments).where(eq(comments.id, rejectedId));

    assert.equal((await api("/api/comments/" + root + "/reports", b, { reason: "spam" })).status, 201);
    const reportPage = await fetch(origin + "/admin/reports?tab=reports", { headers: { Cookie: cookie } });
    assert.equal(reportPage.status, 200);
    assert.match(await reportPage.text(), /合成原评论/);
    assert.equal((await staffPost(moderation, { action: "hide", reason: "合成审计" }, "https://example.test")).status, 403);
    assert.equal((await api(moderation, b, { action: "hide", reason: "合成审计" })).status, 401);
    assert.equal((await staffPost(moderation, { action: "hide", reason: "合成审计" })).status, 200);
    assert.equal((await (await api(feedbackPath, b)).json()).reports[0].result, "hidden");
    assert.equal((await db.select().from(comments).where(eq(comments.id, root)))[0].status, "hidden");
    assert.equal((await staffPost(moderation, { action: "restore", reason: "合成复核" })).status, 200);

    const deletion = await api(feedbackPath, a, { kind: "support", topic: "delete_account", issue: "确认删除测试账号" });
    assert.equal(deletion.status, 201);
    const requestId = (await deletion.json()).id;
    await db.insert(favorites).values({ userId: a.user.id, pluginId: slug });
    await assert.rejects(deleteRequestedAccount(requestId, username, b.user.id), /MATCHING_PENDING_REQUEST_REQUIRED/);
    await deleteRequestedAccount(requestId, username, a.user.id);
    assert.equal((await api(feedbackPath, a)).status, 401);
    assert.equal((await db.select().from(user).where(eq(user.id, a.user.id))).length, 0);
    assert.equal((await db.select().from(favorites).where(eq(favorites.userId, a.user.id))).length, 0);
    assert.equal((await db.select().from(feedback).where(eq(feedback.id, requestId))).length, 0);
    assert.equal((await db.select().from(comments).where(eq(comments.id, root)))[0].body, null);
    assert.equal((await db.select().from(comments).where(eq(comments.rootId, root)))[0].userId, b.user.id);
    assert.ok((await db.select().from(adminAuditLog).where(and(eq(adminAuditLog.action, "support.account_deleted"), eq(adminAuditLog.targetId, requestId)))).length);
    assert.ok((await db.select().from(reports).where(eq(reports.commentId, root))).length);
  } finally {
    if (root) await db.delete(comments).where(eq(comments.id, root));
    await auth.deleteUser(a.user.id);
    await auth.deleteUser(b.user.id);
    await db.delete(adminUser).where(eq(adminUser.id, staff.id));
  }
});
