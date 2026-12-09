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
    // still accept the write and hold the text for review.
    const oldInsert = await db.execute<{ id: string; status: string }>(sql`
      insert into community_comment (plugin_id, user_id, body, submission_key, submission_hash)
      values (${slug}, ${a.user.id}, '回退版本合成评论', ${randomUUID()}, ${"a".repeat(64)})
      returning id, status
    `);
    assert.equal(oldInsert.rows[0].status, "pending");
    const legacyId = oldInsert.rows[0].id;
    assert.equal((await api("/api/comments/" + legacyId + "/discussion")).status, 404);
    assert.equal((await staffPost("/admin/api/reports/" + legacyId, { action: "approve", revision: 1 })).status, 200);
    const [legacyEdit] = await db.update(comments).set({ body: "旧调用者的改稿" }).where(eq(comments.id, legacyId))
      .returning({ status: comments.status, revision: comments.revision });
    assert.deepEqual(legacyEdit, { status: "pending", revision: 3 });
    assert.equal((await api("/api/comments/" + legacyId + "/discussion")).status, 404);
    await db.delete(comments).where(eq(comments.id, oldInsert.rows[0].id));

    const profileHeaders = { Origin: origin, "Content-Type": "application/json", Cookie: a.login.headers.get("cookie")! };
    const visibility = await fetch(origin + "/api/account/public-profile", {
      method: "PATCH", headers: profileHeaders, body: JSON.stringify({ enabled: true }),
    });
    assert.equal(visibility.status, 200);
    const { publicId } = await visibility.json();
    async function checkPublicProfile(secret: string, visible?: string) {
      for (const path of ["/u/" + publicId, "/api/public-profiles/" + publicId + "/activity"]) {
        const response = await api(path);
        assert.equal(response.status, 200, path);
        const content = await response.text();
        assert.ok(!content.includes(secret), path + " exposed unreviewed text");
        if (visible) assert.ok(content.includes(visible), path + " omitted the approved text");
      }
    }
    const submitName = (name: string) => fetch(origin + "/api/account/profile", {
      method: "PATCH", headers: profileHeaders, body: JSON.stringify({ name }),
    });
    const nicknamePath = async () => {
      const [row] = await db.select({ id: user.nicknameRequestId }).from(user).where(eq(user.id, a.user.id));
      assert.ok(row.id);
      return "/admin/api/nicknames/" + row.id;
    };
    const ownSessionText = async () => (await api("/api/account/session", a)).text();
    const ownViewer = async () => JSON.parse(await ownSessionText()).viewer;
    const initialName = (await ownViewer()).name;
    const firstSubmit = await submitName("候选甲");
    assert.equal(firstSubmit.status, 200);
    assert.doesNotMatch(await firstSubmit.text(), /候选甲/);
    const replaced = await nicknamePath();
    const secondSubmit = await submitName("候选乙");
    assert.equal(secondSubmit.status, 200);
    assert.doesNotMatch(await secondSubmit.text(), /候选乙/);
    const latest = await nicknamePath();
    assert.equal((await submitName("候选乙")).status, 200);
    assert.equal(await nicknamePath(), latest);
    assert.equal((await staffPost(replaced, { action: "approve" })).status, 409);
    assert.equal((await api(latest, a, { action: "approve" })).status, 401);
    assert.equal((await staffPost(latest, { action: "approve" }, "https://example.test")).status, 403);
    const pendingSessionText = await ownSessionText();
    assert.doesNotMatch(pendingSessionText, /候选甲|候选乙/);
    assert.equal(JSON.parse(pendingSessionText).viewer.name, initialName);
    assert.deepEqual(JSON.parse(pendingSessionText).viewer.nicknameReview, { status: "pending" });
    const nameQueue = await fetch(origin + "/admin/reports?tab=nicknames", { headers: { Cookie: cookie } });
    assert.equal(nameQueue.status, 200);
    assert.match(await nameQueue.text(), /候选乙/);
    await checkPublicProfile("候选乙");
    const approved = await Promise.all([staffPost(latest, { action: "approve" }), staffPost(latest, { action: "approve" })]);
    assert.deepEqual(approved.map(r => r.status).sort(), [200, 409]);
    assert.equal((await ownViewer()).name, "候选乙");
    assert.equal((await ownViewer()).nicknameReview, undefined);
    const submitRejected = await submitName("官方客服");
    assert.equal(submitRejected.status, 200);
    assert.doesNotMatch(await submitRejected.text(), /官方客服/);
    assert.equal((await staffPost(await nicknamePath(), { action: "reject" })).status, 200);
    const rejectedSessionText = await ownSessionText();
    assert.doesNotMatch(rejectedSessionText, /官方客服/);
    const rejectedName = JSON.parse(rejectedSessionText).viewer;
    assert.equal(rejectedName.name, "候选乙");
    assert.deepEqual(rejectedName.nicknameReview, { status: "rejected" });
    const [audit] = await db.select().from(adminAuditLog).where(and(eq(adminAuditLog.action, "nickname.reject"),
      eq(adminAuditLog.targetId, a.user.id), eq(adminAuditLog.actorId, staff.id)));
    assert.ok(audit);

    await checkPublicProfile("官方客服");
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
    const activityPath = "/api/account/activity?tab=comments";
    const pending = await api(activityPath, a);
    assert.match(pending.headers.get("Cache-Control") ?? "", /private, no-store/);
    const pendingText = await pending.text();
    assert.doesNotMatch(pendingText, /合成原评论/);
    const receipt = JSON.parse(pendingText).rows.find((item: { id: string }) => item.id === root);
    assert.equal(receipt.status, "pending");
    assert.equal(receipt.summary, null);
    assert.equal((await api(activityPath)).status, 401);
    const otherActivity = await api(activityPath, b);
    assert.equal(otherActivity.status, 200);
    assert.ok(!(await otherActivity.json()).rows.some((item: { id: string }) => item.id === root));
    const publicFeed = await api("/api/plugins/" + slug + "/community");
    assert.equal(publicFeed.status, 200);
    assert.doesNotMatch(await publicFeed.text(), /合成原评论/);
    await checkPublicProfile("合成原评论");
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
    const published = await api(discussion);
    assert.equal(published.status, 200);
    assert.equal((await published.json()).thread.author.name, "候选乙");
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
    const privateActivityText = await privateActivity.text();
    assert.doesNotMatch(privateActivityText, /不予公开的合成回复/);
    const rejectedReceipt = JSON.parse(privateActivityText).rows.find((row: { id: string }) => row.id === rejectedId);
    assert.equal(rejectedReceipt.status, "rejected");
    assert.equal(rejectedReceipt.summary, null);
    await db.delete(comments).where(eq(comments.id, rejectedId));

    // Editing a published root comment sends it back to pending without leaking the edited text,
    // while keeping approved replies under it accessible.
    const editedBody = "编辑后待重审的唯一评论正文-EDIT9921";
    const [beforeEdit] = await db.select({ revision: comments.revision }).from(comments).where(eq(comments.id, root));
    const editRes = await fetch(origin + "/api/comments/" + root, {
      method: "PATCH",
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: a.login.headers.get("cookie")! },
      body: JSON.stringify({ body: editedBody, experience: "used", revision: beforeEdit.revision }),
    });
    assert.equal(editRes.status, 200);
    assert.doesNotMatch(await editRes.text(), new RegExp(editedBody));
    const afterEditActivity = await api(activityPath, a);
    const afterEditActivityText = await afterEditActivity.text();
    assert.doesNotMatch(afterEditActivityText, new RegExp(editedBody));
    const editedReceipt = JSON.parse(afterEditActivityText).rows.find((item: { id: string }) => item.id === root);
    assert.equal(editedReceipt.status, "pending");
    assert.equal(editedReceipt.summary, null);
    const feedDuringReReview = await api("/api/plugins/" + slug + "/community");
    const feedDuringReReviewText = await feedDuringReReview.text();
    assert.doesNotMatch(feedDuringReReviewText, new RegExp(editedBody));
    assert.match(feedDuringReReviewText, /应保留的合成回复/);
    const replyLocateDuringReReview = await api("/api/comments/" + replyId + "/discussion");
    assert.equal(replyLocateDuringReReview.status, 200);
    const replyLocateText = await replyLocateDuringReReview.text();
    assert.doesNotMatch(replyLocateText, new RegExp(editedBody));
    assert.match(replyLocateText, /应保留的合成回复/);
    await checkPublicProfile(editedBody);
    const reReviewQueue = await fetch(origin + "/admin/reports", { headers: { Cookie: cookie } });
    assert.equal(reReviewQueue.status, 200);
    assert.match(await reReviewQueue.text(), new RegExp(editedBody));
    const [pendingEdit] = await db.select({ revision: comments.revision }).from(comments).where(eq(comments.id, root));
    assert.equal((await staffPost(moderation, { action: "approve", revision: pendingEdit.revision })).status, 200);
    const feedAfterReReview = await api("/api/plugins/" + slug + "/community");
    assert.match(await feedAfterReReview.text(), new RegExp(editedBody));
    await checkPublicProfile("官方客服", editedBody);

    assert.equal((await api("/api/comments/" + root + "/reports", b, { reason: "spam" })).status, 201);
    const reportPage = await fetch(origin + "/admin/reports?tab=reports", { headers: { Cookie: cookie } });
    assert.equal(reportPage.status, 200);
    assert.match(await reportPage.text(), new RegExp(editedBody));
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
