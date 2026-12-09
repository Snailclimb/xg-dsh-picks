import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { database, closeDatabase } from "../../src/server/community/db";
import { comments, moderationLog, ratings, reports, session } from "../../src/server/community/schema";
import { moderateComment } from "../../src/server/community/store";
import type { CommunityFeed, CommunityMe } from "../../src/lib/community";
import { returnDirectoryHref } from "../../src/lib/plugin-links";
import { defaultWechatProfile } from "../../src/server/community/wechat-profile";
import { githubCredentials } from "../../src/server/community/config";
import { approveFixtureComment, assertTestEnvironment, makeTestUser, testSessions } from "./test-sessions";

const origin = assertTestEnvironment();
const plugin = "featherhunter-dsh-prompt";
const other = "vncn-tvx-dsh-zotero";
const path = (suffix: string, id = plugin) => `/api/plugins/${id}/${suffix}`;
let auth: Awaited<ReturnType<typeof testSessions>>;
let first: Awaited<ReturnType<typeof makeTestUser>>;
let second: typeof first;
const accountIds: string[] = [];

before(async () => {
  auth = await testSessions();
  first = await makeTestUser(auth, "测试甲");
  accountIds.push(first.user.id);
  second = await makeTestUser(auth, "测试乙");
  accountIds.push(second.user.id);
});

after(async () => {
  for (const id of accountIds) await auth.deleteUser(id);
  await closeDatabase();
});

async function request(url: string, options: {
  method?: string;
  cookie?: string | null;
  body?: unknown;
  origin?: string;
  key?: string;
} = {}) {
  const headers = new Headers();
  if (options.cookie) headers.set("Cookie", options.cookie);
  if (options.method) headers.set("Origin", options.origin ?? origin);
  if (options.body !== undefined) headers.set("Content-Type", "application/json");
  if (options.key) headers.set("Idempotency-Key", options.key);
  const result = await fetch(origin + url, {
    method: options.method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  return { result, body: await result.json() };
}

const cookie = (person: typeof first) => person.login.headers.get("cookie");
const read = async (id = plugin): Promise<CommunityFeed> => {
  const data = await request(path("community", id));
  assert.equal(data.result.status, 200);
  return data.body;
};

test("authentication, public catalog, origin checks and validated return paths", async () => {
  const anonymous = await request(path("me"));
  assert.equal(anonymous.result.status, 200);
  assert.match(anonymous.result.headers.get("cache-control") ?? "", /private, no-store/);
  assert.equal((anonymous.body as CommunityMe).viewer, null);
  assert.equal((await request(path("rating"), { method: "PUT", body: { value: 3, used: true } })).result.status, 401);
  assert.equal((await request(path("rating"), { method: "PUT", cookie: cookie(first), origin: "https://example.test", body: { value: 3, used: true } })).result.status, 403);
  assert.equal((await request(path("community", "not-a-published-plugin"))).result.status, 404);
  assert.equal((await request(path("community") + "?cursor=invalid")).result.status, 400);
  const expired = await auth.login({ userId: first.user.id });
  await database().update(session).set({ expiresAt: new Date(0) }).where(eq(session.id, expired.session.id));
  assert.equal((await request(path("rating"), { method: "DELETE", cookie: expired.headers.get("cookie") })).result.status, 401);
  assert.equal((await request("/api/auth/sign-in/email", { method: "POST", body: {} })).result.status, 404);
  assert.equal((await request("/api/auth/sign-up/email", { method: "POST", body: {} })).result.status, 404);
  assert.equal((await request("/api/auth/sign-in/github", { method: "POST", body: { pluginId: plugin, section: "comments" } })).result.status, githubCredentials() ? 200 : 503);
  assert.equal(returnDirectoryHref("?returnTo=https://example.test&category=writing&page=2&sort=npm"), "/?category=writing&sort=npm&page=2#plugins");
});

test("account session upgrades a seven-day login and renews its cookie and database expiry together", async () => {
  const login = await auth.login({ userId: first.user.id });
  const check = () => request("/api/account/session", { cookie: login.headers.get("cookie") });
  const day = 24 * 60 * 60 * 1000;
  const now = Date.now();
  const target = eq(session.id, login.session.id);
  await database().update(session).set({ expiresAt: new Date(now + 7 * day) }).where(target);
  const renewed = await check();
  assert.equal(renewed.body.viewer?.id, first.user.id);
  assert.ok(renewed.result.headers.getSetCookie().some(value =>
    value.startsWith("better-auth.session_token=") && value.includes("Max-Age=2592000") && value.includes("HttpOnly")));
  const [stored] = await database().select().from(session).where(target);
  assert.ok(stored.expiresAt.getTime() >= now + 30 * day);
  assert.deepEqual((await check()).result.headers.getSetCookie(), []);
  await database().update(session).set({ expiresAt: new Date(now - 1000) }).where(target);
  assert.equal((await check()).body.viewer, null);
});

test("ratings aggregate two users, preserve uniqueness, allow change and removal, and enforce persistent rate limits", async () => {
  const rate = (value: unknown, person: typeof first) =>
    request(path("rating"), { method: "PUT", cookie: cookie(person), body: { value } });
  assert.deepEqual((await read()).rating, { average: null, count: 0 });
  assert.equal((await rate(6, first)).result.status, 400);
  assert.equal((await request(path("rating"), { method: "PUT", cookie: cookie(first), body: { value: 4, used: false } })).result.status, 400);
  assert.equal((await request(path("rating"), { method: "PUT", cookie: cookie(first), body: { value: 4, used: true, userId: second.user.id } })).result.status, 400);
  const two = await Promise.all([rate(5, first), rate(5, first),
    request(path("rating"), { method: "PUT", cookie: cookie(second), body: { value: 2, used: true } })]);
  assert.ok(two.every(({ result }) => result.status === 200));
  const stored = await database().select({ userId: ratings.userId, used: ratings.used }).from(ratings).where(eq(ratings.pluginId, plugin));
  assert.equal(stored.find(row => row.userId === first.user.id)?.used, null);
  assert.equal(stored.find(row => row.userId === second.user.id)?.used, null);
  assert.deepEqual((await read()).rating, { average: 3.5, count: 2 });
  assert.deepEqual((await read(other)).rating, { average: null, count: 0 });
  // Simulate a confirmation stored by an older version before changing the score.
  const secondRating = and(eq(ratings.pluginId, plugin), eq(ratings.userId, second.user.id));
  await database().update(ratings).set({ used: true }).where(secondRating);
  assert.equal((await rate(4, second)).result.status, 200);
  const [legacy] = await database().select({ used: ratings.used }).from(ratings).where(secondRating);
  assert.equal(legacy.used, true);
  assert.deepEqual((await read()).rating, { average: 4.5, count: 2 });
  const mine = await request(path("me"), { cookie: cookie(second) });
  assert.equal(mine.body.rating, 4);
  assert.equal(mine.body.viewer.name, defaultWechatProfile(second.user.id).name);
  assert.ok(!JSON.stringify(mine.body).includes(second.user.email));
  assert.equal((await request(path("rating"), { method: "DELETE", cookie: cookie(first) })).result.status, 200);
  assert.deepEqual((await read()).rating, { average: 4, count: 1 });
  const burst = await Promise.all(Array.from({ length: 8 }, () => rate(5, first)));
  assert.equal(burst.filter((x) => x.result.status === 429).length, 1);
  const blocked = await rate(4, first);
  assert.equal(blocked.result.status, 429);
  assert.ok(Number(blocked.result.headers.get("retry-after")) > 0);
});

test("comments are plain text, idempotent, versioned, owned and moderated", async () => {
  const content = "测试第一行\n<img src=x onerror=alert(1)> 测试第二行";
  const key = randomUUID();
  const create = (body: string, person = first, keyValue = key) =>
    request(path("comments"), { method: "POST", cookie: cookie(person), key: keyValue, body: { body, experience: "used" } });
  const [a, b] = await Promise.all([create(content), create(content)]);
  assert.deepEqual([a.result.status, b.result.status].sort(), [200, 201]);
  assert.equal(a.body.id, b.body.id);
  const id = a.body.id as string;
  assert.equal((await create("另外的内容")).result.status, 409);
  assert.equal((await create("🙂", second, randomUUID())).result.status, 400);
  assert.equal((await create("🙂".repeat(2001), second, randomUUID())).result.status, 400);
  const otherComment = await create("乙的评论", second, randomUUID());
  assert.equal((await read()).comments.length, 0);
  await approveFixtureComment(id);
  await approveFixtureComment(otherComment.body.id);
  const result = await read();
  assert.equal(result.comments.length, 2);
  assert.equal(result.comments.find((comment) => comment.id === id && comment.status === "visible" && comment.body === content)?.id, id);
  assert.ok(!JSON.stringify(result).includes(first.user.id) && !JSON.stringify(result).includes(first.user.email));
  assert.equal((await read(other)).comments.length, 0);
  const ownership = await request(path("me") + "?comment=" + id + "&comment=" + otherComment.body.id, { cookie: cookie(first) });
  assert.deepEqual(ownership.body.ownedCommentIds, [id]);
  const comment = "/api/comments/" + id;
  const edit = (person: typeof first, body: string, revision: number) =>
    request(comment, { method: "PATCH", cookie: cookie(person), body: { body, revision, experience: null } });
  assert.equal((await edit(second, "越权编辑", 2)).result.status, 403);
  assert.equal((await request(comment, { method: "DELETE", cookie: cookie(second) })).result.status, 403);
  assert.equal((await edit(first, "更新后的评论", 2)).result.status, 200);
  assert.equal((await edit(first, "过期编辑", 2)).result.status, 409);
  assert.ok(!(await read()).comments.some(row => row.id === id));
  await approveFixtureComment(id, 3);
  const report = () => request(comment + "/reports", { method: "POST", cookie: cookie(second), body: { reason: "spam" } });
  const firstReport = await report();
  const duplicateReport = await report();
  assert.deepEqual([firstReport.result.status, duplicateReport.result.status], [201, 200]);
  assert.equal(firstReport.body.created, true);
  assert.equal(duplicateReport.body.created, false);
  assert.equal((await database().select().from(reports).where(eq(reports.commentId, id))).length, 1);
  await moderateComment(id, "hide", "isolated-test");
  assert.ok(!(await read()).comments.some((row) => row.id === id));
  assert.equal((await report()).result.status, 404);
  await moderateComment(id, "restore", "isolated-test");
  assert.equal((await read()).comments.some((row) => row.id === id && row.status === "visible" && row.body === "更新后的评论"), true);
  const actions = await database().select().from(moderationLog).where(eq(moderationLog.commentId, id));
  assert.deepEqual(actions.map(row => row.action).sort(), ["approve", "approve", "hide", "restore"]);
  assert.equal((await request(comment, { method: "DELETE", cookie: cookie(first) })).result.status, 200);
  assert.ok(!(await read()).comments.some((row) => row.id === id));
  assert.equal((await database().select().from(comments).where(eq(comments.id, id)))[0].body, null);
});

test("cursor pages are stable for identical timestamps, and logout clears the database session", async () => {
  const createdAt = new Date("2025-01-01T00:00:00.000Z");
  await database().insert(comments).values(Array.from({ length: 23 }, (_, i) => ({
    userId: first.user.id, pluginId: other, body: "分页样本 " + i, status: "visible" as const,
    submissionKey: randomUUID(), submissionHash: "test", createdAt,
  })));
  const page = await read(other);
  assert.equal(page.comments.length, 20);
  assert.ok(page.nextCursor);
  const next = await request(path("community", other) + "?cursor=" + page.nextCursor);
  assert.equal(next.result.status, 200);
  assert.equal(next.body.comments.length, 3);
  assert.equal(next.body.nextCursor, null);
  assert.equal(new Set([...page.comments, ...next.body.comments].map(({ id }) => id)).size, 23);
  const logout = await request("/api/auth/sign-out", { method: "POST", cookie: cookie(second), body: {} });
  assert.equal(logout.result.status, 200);
  assert.equal((await request(path("me"), { cookie: cookie(second) })).body.viewer, null);
  assert.equal((await database().select().from(session).where(and(eq(session.userId, second.user.id), eq(session.id, second.login.session.id)))).length, 0);
});
