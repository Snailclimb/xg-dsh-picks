import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { eq } from "drizzle-orm";
import { publicPlugins } from "../../src/data/public-catalog";
import { readPublicCatalog } from "../../src/server/catalog/public-runtime";
import { activity, importFavorites } from "../../src/server/community/account-store";
import { readActivityCursor } from "../../src/server/community/validation";
import { closeDatabase, database } from "../../src/server/community/db";
import { comments, session } from "../../src/server/community/schema";
import { moderateComment } from "../../src/server/community/store";
import { approveFixtureComment, assertTestEnvironment, makeTestUser, testSessions } from "./test-sessions";

const origin = assertTestEnvironment();
const plugin = "featherhunter-dsh-prompt";
const other = "vncn-tvx-dsh-zotero";
const pluginPath = "/api/plugins/" + plugin;
let auth: Awaited<ReturnType<typeof testSessions>>;
type Person = Awaited<ReturnType<typeof makeTestUser>>;
let a: Person;
let b: Person;

before(async () => {
  auth = await testSessions();
  a = await makeTestUser(auth, "账户甲");
  b = await makeTestUser(auth, "账户乙");
});
after(async () => {
  for (const person of [a, b]) if (person) await auth.deleteUser(person.user.id);
  await closeDatabase();
});

async function request(path: string, options: { person?: Person; method?: string; body?: object; key?: string; expected?: string; site?: string } = {}) {
  const headers = new Headers();
  if (options.method) headers.set("Origin", options.site ?? origin);
  if (options.person) headers.set("Cookie", options.person.login.headers.get("cookie")!);
  if (options.expected) headers.set("X-Account-Id", options.expected);
  if (options.key) headers.set("Idempotency-Key", options.key);
  if (options.body) headers.set("Content-Type", "application/json");
  const res = await fetch(origin + path, { method: options.method, headers, body: options.body ? JSON.stringify(options.body) : undefined });
  const json = await res.json();
  return { status: res.status, headers: res.headers, json };
}

test("private session, bounded activity, concurrent import and accounts remain isolated", async () => {
  const root = "/api/account";
  assert.equal((await request(root + "/activity?tab=favorites")).status, 401);
  assert.deepEqual((await request(root + "/session")).json.favoriteIds, []);
  const mine = await request(root + "/session", { person: a });
  assert.equal(mine.json.viewer.id, a.user.id);
  assert.equal(mine.json.viewer.email, undefined);
  assert.match(mine.headers.get("cache-control")!, /private, no-store/);
  assert.equal((await request(root + "/activity?tab=favorites", { person: b, expected: a.user.id })).status, 409);
  assert.equal((await request(root + "/favorites/" + plugin, { person: a, method: "PUT", body: { saved: true }, site: "https://elsewhere.test" })).status, 403);
  assert.equal((await request(root + "/favorites/" + plugin, { person: b, method: "PUT", body: { saved: true }, expected: a.user.id })).status, 409);
  assert.equal((await request(root + "/favorites/" + plugin, { person: a, method: "PUT", body: { saved: true, userId: b.user.id } })).status, 400);

  const ids = [...new Set([plugin, ...publicPlugins.map(({ id }) => id)])].slice(0, 23);
  const merge = () => request(root + "/favorites/import", { person: a, method: "POST", body: { ids: [...ids, plugin, "not-a-plugin"] } });
  const imports = await Promise.all([merge(), merge()]);
  for (const item of imports) {
    assert.equal(item.status, 200);
    assert.deepEqual(new Set(item.json.favoriteIds), new Set(ids));
    assert.equal(item.json.favoriteIds.length, ids.length);
  }
  assert.deepEqual((await request(root + "/session", { person: b })).json.favoriteIds, []);
  const first = await request(root + "/activity?tab=favorites", { person: a });
  assert.equal(first.json.rows.length, Math.min(ids.length, 20));
  const rows = [...first.json.rows];
  if (ids.length > 20) {
    const last = await request(root + "/activity?tab=favorites&cursor=" + first.json.nextCursor, { person: a });
    assert.equal(last.json.rows.length, ids.length - 20);
    rows.push(...last.json.rows);
  } else {
    assert.equal(first.json.nextCursor, null);
  }
  assert.deepEqual(new Set(rows.map(row => row.pluginId)), new Set(ids));
  assert.equal((await request(root + "/favorites/" + plugin, { person: a, method: "PUT", body: { saved: false } })).json.favoriteIds.includes(plugin), false);
  assert.equal((await request(root + "/activity?tab=favorites&cursor=%3Cinvalid%3E", { person: a })).status, 400);

  const expired = await auth.login({ userId: a.user.id });
  await database().update(session).set({ expiresAt: new Date(0) }).where(eq(session.id, expired.session.id));
  const rejected = await fetch(origin + root + "/activity?tab=comments", { headers: { Cookie: expired.headers.get("cookie")! } });
  assert.equal(rejected.status, 401);
});

// Exercise both pages even when the checked-in public catalog has fewer than 21 plugins.
test("favorites paginate without gaps across equal timestamps", async () => {
  const ids = Array.from({ length: 23 }, (_, i) => "test-favorite-" + i);
  const catalog = { ...await readPublicCatalog(), publicCommunityPluginIds: ids };
  await importFavorites(a.user.id, ids, catalog);
  const first = await activity(a.user.id, "favorites", undefined, catalog);
  assert.equal(first.rows.length, 20);
  assert.ok(first.nextCursor);
  const last = await activity(a.user.id, "favorites", readActivityCursor(first.nextCursor, false), catalog);
  assert.equal(last.rows.length, 3);
  assert.equal(last.nextCursor, null);
  assert.deepEqual(new Set([...first.rows, ...last.rows].map(row => row.pluginId)), new Set(ids));
});

function post(person: Person, body: string, replyToId?: string, key = randomUUID(), path = pluginPath) {
  return request(path + "/comments", { person, key, method: "POST", body: { body, ...(replyToId ? { replyToId } : {}) } });
}

test("flattened replies, stable pagination, redacted parents, and private activity", async () => {
  const root = (await post(a, "仅供测试的原评论")).json.id;
  await approveFixtureComment(root);
  const key = randomUUID();
  const first = (await post(b, "仅供测试的第一条回复", root, key)).json.id;
  await approveFixtureComment(first);
  const second = (await post(a, "<b>保持为纯文本</b>", first)).json.id;
  await approveFixtureComment(second);
  assert.equal((await post(b, "仅供测试的第一条回复", root, key)).json.id, first);
  assert.equal((await post(b, "仅供测试的第一条回复", first, key)).status, 409);
  assert.equal((await post(b, "跨插件回复", root, randomUUID(), "/api/plugins/" + other)).status, 404);
  assert.equal((await request(pluginPath + "/comments", {
    person: a, method: "POST", key: randomUUID(), body: { body: "指定错误根", replyToId: first, rootId: randomUUID() },
  })).status, 400);

  const timestamp = new Date("2026-01-01T00:00:00Z");
  await database().insert(comments).values(Array.from({ length: 13 }, (_, index) => ({
    pluginId: plugin, userId: b.user.id, body: "分页回复 " + index, status: "visible" as const, rootId: root, replyToId: root,
    createdAt: timestamp, submissionKey: randomUUID(), submissionHash: "isolated",
  })));
  const feed = (await request(pluginPath + "/community")).json;
  const thread = feed.comments.find((row: { id: string }) => row.id === root);
  assert.equal(thread.replies.length, 3);
  assert.equal(thread.replyCount, 15);
  const more = await request("/api/comments/" + root + "/replies?cursor=" + thread.nextReplyCursor);
  const last = await request("/api/comments/" + root + "/replies?cursor=" + more.json.nextCursor);
  assert.equal(more.json.replies.length, 10);
  assert.equal(last.json.replies.length, 2);
  assert.equal(new Set([...thread.replies, ...more.json.replies, ...last.json.replies].map(row => row.id)).size, 15);

  const locate = (id: string) => request("/api/comments/" + id + "/discussion");
  const found = (await locate(second)).json;
  assert.equal(found.thread.id, root);
  assert.equal(found.target.rootId, root);
  assert.equal(found.target.replyTo.id, first);
  assert.equal(found.target.body, "<b>保持为纯文本</b>");
  await moderateComment(first, "hide", "isolated-test");
  assert.equal((await locate(first)).status, 404);
  assert.deepEqual((await locate(second)).json.target.replyTo, { id: null, name: null });
  assert.equal((await post(b, "不应回复", first)).status, 404);
  assert.equal((await request("/api/account/activity?tab=comments", { person: b })).json.rows.find((row: { id: string }) => row.id === first).summary, null);
  await moderateComment(first, "restore", "isolated-test");
  assert.equal((await locate(first)).status, 200);
  assert.equal((await request("/api/comments/" + root, { person: a, method: "DELETE" })).status, 200);
  const retained = (await locate(second)).json;
  assert.equal(retained.thread.status, "deleted");
  assert.equal(retained.thread.body, undefined);
  assert.equal(retained.thread.author, undefined);
  assert.equal((await post(b, "回复可见后代", second)).status, 201);
  assert.equal((await post(b, "不应回复占位", root)).status, 404);
  const activity = (await request("/api/account/activity?tab=comments", { person: a })).json.rows;
  assert.equal(activity.find((row: { id: string }) => row.id === root).summary, null);
  assert.equal(activity.find((row: { id: string }) => row.id === second).rootId, root);
  assert.ok(!activity.some((row: { id: string }) => row.id === first));
});

test("plugin lists stay private until shared, preserve item order and revoke old links", async () => {
  const id = randomUUID();
  const url = "/api/account/lists/" + id;
  const entries = [{ pluginId: other, note: "先用这个" }, { pluginId: plugin, note: "第二步" }];
  const body = { title: "配合使用的插件", entries, revision: 0 };
  assert.equal((await request(url, { method: "PUT", body })).status, 401);
  const created = await request(url, { person: a, method: "PUT", body });
  assert.equal(created.status, 201);
  assert.equal(created.json.shareToken, null);
  assert.equal((await fetch(origin + "/lists/" + id)).status, 404);
  const mine = (await request("/api/account/lists", { person: a })).json.lists.find((list: { id: string }) => list.id === id);
  assert.deepEqual(mine.entries, entries);
  assert.equal((await request("/api/account/lists", { person: b })).json.lists.length, 0);
  const share = (revision: number, shared: boolean, person = a) => request(url, { person, method: "PATCH", body: { revision, shared } });
  assert.equal((await share(1, true, b)).status, 409);
  const enabled = await share(1, true);
  const link = origin + "/lists/" + enabled.json.shareToken;
  assert.equal(enabled.status, 200);
  assert.equal((await fetch(link)).status, 200);
  assert.equal((await request(url, { person: a, method: "PUT", body: { ...body, revision: 1 } })).status, 409);
  assert.equal((await request(url, { person: a, method: "PUT", body: { ...body, revision: 2, entries: [entries[0], entries[0]] } })).status, 400);
  const update = await request(url, { person: a, method: "PUT", body: { ...body, entries: [...entries].reverse(), revision: 2 } });
  assert.equal(update.status, 200);
  assert.equal(update.json.shareToken, enabled.json.shareToken);
  assert.deepEqual(update.json.entries, [...entries].reverse());
  assert.equal((await share(3, false)).json.shareToken, null);
  assert.equal((await fetch(link)).status, 404);
  const newToken = (await share(4, true)).json.shareToken;
  assert.notEqual(newToken, enabled.json.shareToken);
  const remove = (person: Person, revision: number) => request(url, { person, method: "DELETE", body: { revision } });
  assert.equal((await remove(b, 5)).status, 409);
  assert.equal((await remove(a, 4)).status, 409);
  assert.equal((await fetch(origin + "/lists/" + newToken)).status, 200);
  assert.equal((await remove(a, 5)).status, 200);
  assert.equal((await fetch(origin + "/lists/" + newToken)).status, 404);
  assert.equal((await request("/api/account/lists", { person: a })).json.lists.some((list: { id: string }) => list.id === id), false);
  assert.equal((await fetch(link)).status, 404);
});
