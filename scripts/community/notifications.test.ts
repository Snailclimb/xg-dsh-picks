import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, after, test } from "node:test";
import { eq } from "drizzle-orm";
import { publicPlugins } from "../../src/data/public-catalog";
import { database, closeDatabase } from "../../src/server/community/db";
import { comments, communityReads, favorites, pluginUpdates, updateDeliveries } from "../../src/server/community/schema";
import { notifications } from "../../src/server/community/notifications";
import { engagementGet, engagementPut, getNotifications, readNotifications, recordRead } from "../../src/server/community/social-handlers";
import { assertTestEnvironment, testSessions, makeTestUser } from "./test-sessions";

const origin = assertTestEnvironment();
const plugin = publicPlugins.find(p => p.metrics.npm.state === "confirmed" && p.metrics.npm.version?.publishedAt)!;
let auth: Awaited<ReturnType<typeof testSessions>>;
let a: Awaited<ReturnType<typeof makeTestUser>>;
let b: typeof a;
let root: string;
before(async () => {
  auth = await testSessions(); a = await makeTestUser(auth, "消息甲"); b = await makeTestUser(auth, "消息乙");
  root = randomUUID();
  await database().insert(comments).values({ id: root, userId: a.user.id, pluginId: plugin.id, body: "消息测试评论", status: "visible", submissionKey: randomUUID(), submissionHash: "test" });
});
after(async () => {
  for (const person of [a, b]) if (person) await auth.deleteUser(person.user.id);
  await closeDatabase();
});
function req(person?: typeof a, body?: object, expected?: string, site = origin) {
  const headers = new Headers({ Origin: site });
  if (person) headers.set("Cookie", person.login.headers.get("cookie")!);
  if (expected) headers.set("X-Account-Id", expected);
  if (body) headers.set("Content-Type", "application/json");
  return new Request(origin + "/api/test", { method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined });
}
const context = (id: string) => ({ params: Promise.resolve({ id }) });

test("likes are idempotent, private, reversible; hidden comments retract notifications", async () => {
  const put = engagementPut("comment");
  assert.equal((await put(req(undefined, { liked: true }), context(root))).status, 401);
  assert.equal((await put(req(a, { liked: true }, b.user.id), context(root))).status, 409);
  assert.equal((await put(req(b, { liked: true }, undefined, "https://evil.test"), context(root))).status, 403);
  for (let i = 0; i < 2; i++) assert.equal((await put(req(b, { liked: true }), context(root))).status, 200);
  const state = await (await engagementGet("comment")(req(b), context(root))).json();
  assert.equal(state.likes, 1); assert.equal(state.liked, true);
  let inbox = await notifications(a.user.id);
  assert.equal(inbox.rows.length, 1); assert.equal(inbox.rows[0].kind, "like");
  assert.equal((await notifications(b.user.id)).rows.length, 0);
  const id = inbox.rows[0].id;
  assert.deepEqual((await (await readNotifications(req(b, { ids: [id] }))).json()).readIds, []);
  assert.deepEqual((await (await readNotifications(req(a, { ids: [id] }))).json()).readIds, [id]);
  inbox = await notifications(a.user.id); assert.equal(inbox.unread, 0); assert.equal(inbox.rows[0].read, true);
  await database().update(comments).set({ status: "hidden" }).where(eq(comments.id, root));
  assert.equal((await notifications(a.user.id)).rows.length, 0);
  assert.equal((await put(req(b, { liked: true }), context(root))).status, 404);
  await database().update(comments).set({ status: "visible" }).where(eq(comments.id, root));
  await put(req(b, { liked: false }), context(root));
  assert.equal((await notifications(a.user.id)).rows.length, 0);
});

test("historical plugin deliveries never appear in the inbox or accept read receipts", async () => {
  const id = "version:" + randomUUID();
  await database().insert(pluginUpdates).values({ id, pluginId: plugin.id, kind: "version", title: "旧版本", body: "历史更新" });
  try {
    await database().insert(updateDeliveries).values({ userId: a.user.id, updateId: id });
    for (const query of ["", "?group=updates", "?group=all", "?group=community"]) {
      const response = await getNotifications(new Request(origin + "/api/account/notifications" + query, { headers: req(a).headers }));
      assert.equal(response.status, 200);
      const inbox = await response.json();
      assert.deepEqual(inbox.rows, []);
      assert.equal(inbox.unread, 0);
      assert.deepEqual(inbox.counts, { all: 0, updates: 0, community: 0 });
    }
    assert.deepEqual((await (await readNotifications(req(a, { ids: [id] }))).json()).readIds, []);
  } finally {
    await database().delete(pluginUpdates).where(eq(pluginUpdates.id, id));
  }
});

test("favorite comments and replies paginate together and preserve isolation", async () => {
  await database().insert(favorites).values({ userId: a.user.id, pluginId: plugin.id });
  const at = new Date(Date.now() + 1000);
  await database().insert(comments).values(Array.from({ length: 25 }, () => ({
    userId: b.user.id, pluginId: plugin.id, body: "收到的回复", status: "visible" as const, rootId: root, replyToId: root,
    submissionKey: randomUUID(), submissionHash: "test", createdAt: at,
  })));
  const [comment] = await database().insert(comments).values({
    userId: b.user.id, pluginId: plugin.id, body: "收藏后的新评论", status: "visible",
    submissionKey: randomUUID(), submissionHash: "test", createdAt: new Date(at.getTime() + 1000),
  }).returning();
  const first = await notifications(a.user.id);
  assert.equal(first.rows.length, 20);
  assert.equal(first.unread, 26);
  assert.equal(first.rows[0].kind, "comment");
  assert.ok(first.rows[0].href.includes("discussion=" + comment.id));
  const second = await notifications(a.user.id, JSON.parse(Buffer.from(first.nextCursor!, "base64url").toString()));
  assert.equal(second.rows.length, 6);
  assert.equal(second.nextCursor, null);
  const all = [...first.rows, ...second.rows];
  assert.equal(new Set(all.map(row => row.id)).size, 26);
  assert.ok(all.slice(1).every(row => row.kind === "reply" && row.href.includes("discussion=")));
  const legacy = await (await getNotifications(new Request(origin + "/api/account/notifications?group=updates", { headers: req(a).headers }))).json();
  assert.deepEqual(legacy.rows, []);
  assert.equal(legacy.nextCursor, null);
  assert.deepEqual(legacy.counts, { all: 26, updates: 0, community: 26 });
  assert.equal((await notifications(b.user.id)).rows.length, 0);
  assert.equal((await getNotifications(req())).status, 401);
  assert.equal((await getNotifications(req(a, undefined, b.user.id))).status, 409);
  const bad = new Request(origin + "/api/account/notifications?cursor=invalid", { headers: { Cookie: a.login.headers.get("cookie")! } });
  assert.equal((await getNotifications(bad)).status, 400);
});

test("plugin likes and daily reader identity are deduplicated", async () => {
  const put = engagementPut("plugin");
  await put(req(a, { liked: true }), context(plugin.id));
  await put(req(a, { liked: true }), context(plugin.id));
  const before = await (await engagementGet("plugin")(req(a), context(plugin.id))).json();
  const body = { visitor: randomUUID() };
  await recordRead(req(a, body), context(plugin.id));
  await recordRead(req(a, { visitor: randomUUID() }), context(plugin.id));
  const state = await (await engagementGet("plugin")(req(a), context(plugin.id))).json();
  assert.equal(state.likes, before.likes); assert.equal(state.liked, true);
  assert.equal(state.views, before.views + 1);
  assert.equal((await recordRead(req(a, body), context("not-public"))).status, 404);
  assert.equal((await recordRead(req(a, { visitor: "invalid" }), context(plugin.id))).status, 400);
  // Test DB only; do not retain synthetic analytics.
  await database().delete(communityReads).where(eq(communityReads.pluginId, plugin.id));
});
