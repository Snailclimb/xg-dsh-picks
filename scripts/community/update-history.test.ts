import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { eq, inArray, like, sql } from "drizzle-orm";
import { publicPlugins } from "../../src/data/public-catalog";
import { database, closeDatabase } from "../../src/server/community/db";
import { favorites, notificationReads, pluginUpdates, updateSyncState, updateDeliveries } from "../../src/server/community/schema";
import { notifications } from "../../src/server/community/notifications";
import { archivePublicVersions, deliverUpdates, updateHistory } from "../../src/server/community/plugin-updates";
import { setFavorite } from "../../src/server/community/account-store";
import { githubRepository, releaseUpdates, syncPluginUpdates } from "../../src/server/community/update-sync";
import { publishAnnouncement } from "../../src/server/admin/plugin-updates";
import { adminAuditLog, adminSession, adminUser } from "../../src/server/admin/schema";
import { closeAdminDatabase } from "../../src/server/admin/db";
import type { AdminIdentity } from "../../src/server/admin/auth";
import { assertTestEnvironment, makeTestUser, testSessions } from "./test-sessions";

assertTestEnvironment();
const plugin = publicPlugins.find(p => p.metrics.npm.state === "confirmed" && p.metrics.npm.version?.publishedAt)!;
const repository = githubRepository(plugin.repositoryUrl)!;
const stamp = randomUUID();
const addedIds: string[] = [];
let auth: Awaited<ReturnType<typeof testSessions>>;
let a: Awaited<ReturnType<typeof makeTestUser>>;
let b: typeof a;
let staff: AdminIdentity;
const since = new Date(Date.now() - 86_400_000);
const publishedAt = new Date(Date.now() - 3_600_000).toISOString();
const release = (id: number, overrides: object = {}) => ({ id, tag_name: `v${id}`, name: `Release ${id}`, body: "发布说明 <script>alert(1)</script>",
  html_url: "https://evil.invalid/tracker", draft: false, prerelease: false, published_at: publishedAt, ...overrides });
async function archivedUpdate(id: string) {
  const [row] = await database().select().from(pluginUpdates).where(eq(pluginUpdates.id, id));
  return row;
}

before(async () => {
  auth = await testSessions(); a = await makeTestUser(auth, "历史甲"); b = await makeTestUser(auth, "历史乙");
  await database().insert(favorites).values([{ userId: a.user.id, pluginId: plugin.id, createdAt: since }, { userId: b.user.id, pluginId: plugin.id }]);
  const [actor] = await database().insert(adminUser).values({ username: stamp, name: "公告编辑", email: stamp + "@example.test", role: "editor" }).returning();
  const expires = new Date(Date.now() + 3600_000);
  const [session] = await database().insert(adminSession).values({ userId: actor.id, token: randomUUID(), expiresAt: expires }).returning();
  staff = { id: actor.id, name: actor.name, username: actor.username, role: "editor", sessionId: session.id,
    sessionCreatedAt: new Date(), sessionExpiresAt: expires, idleExpiresAt: expires, absoluteExpiresAt: expires };
});
after(async () => {
  for (const person of [a, b]) if (person) await auth.deleteUser(person.user.id);
  if (staff) {
    await database().delete(adminUser).where(eq(adminUser.id, staff.id));
  }
  if (addedIds.length) await database().delete(pluginUpdates).where(inArray(pluginUpdates.id, addedIds));
  await database().delete(pluginUpdates).where(like(pluginUpdates.id, `github:%:90000%`));
  await database().delete(updateSyncState).where(inArray(updateSyncState.repository, [repository, "_github_cooldown"]));
  await closeAdminDatabase(); await closeDatabase();
});

test("GitHub source validates repositories and excludes drafts, prereleases and future releases", () => {
  assert.equal(githubRepository("https://github.com/Owner/Repo.git"), "owner/repo");
  for (const url of ["https://github.com.evil.test/a/b", "http://github.com/a/b", "https://user:pass@github.com/a/b", "https://github.com/a/b/issues"]) assert.equal(githubRepository(url), null);
  const data = [release(90000001), release(90000002, { draft: true }), release(90000003, { prerelease: true }), release(90000004, { published_at: "2099-01-01T00:00:00Z" })];
  const rows = releaseUpdates(data, repository, [plugin.id]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sourceUrl, `https://github.com/${repository}/releases/tag/v90000001`);
  assert.equal(rows[0].body, data[0].body);
});

test("GitHub history paginates, resumes, remains immutable and does not redeliver on retries", async () => {
  const seen: number[] = [];
  const transport: typeof fetch = async (url, init) => {
    assert.equal(init?.redirect, "error");
    if (!new URL(String(url)).pathname.endsWith("/releases")) return Response.json({ private: false });
    const page = Number(new URL(String(url)).searchParams.get("page")); seen.push(page);
    return Response.json(page === 1 ? Array.from({ length: 100 }, (_, i) => release(90000001 + i)) : [release(90000101)]);
  };
  const first = await syncPluginUpdates({ fetch: transport, repositories: [repository], force: true, requestBudget: 2 });
  assert.equal(first.failed, 0); assert.equal(first.requests, 2); assert.ok(first.inserted >= 100);
  assert.equal((await database().select().from(updateSyncState).where(eq(updateSyncState.repository, repository)))[0].nextPage, 2);
  const second = await syncPluginUpdates({ fetch: transport, repositories: [repository], force: true, requestBudget: 2 });
  assert.equal(second.failed, 0); assert.deepEqual(seen, [1, 2]);
  const firstId = `github:${plugin.id}:90000001`;
  await database().insert(notificationReads).values({ userId: a.user.id, eventId: firstId });
  const duplicate = await syncPluginUpdates({ fetch: async url => Response.json(String(url).includes("/releases?") ? [release(90000001, { body: "上游被改写" })] : { private: false }), repositories: [repository], force: true });
  assert.equal(duplicate.inserted, 0);
  assert.equal((await archivedUpdate(firstId))?.body, release(90000001).body);
  assert.equal((await notifications(b.user.id)).rows.filter(row => row.kind === "github_release").length, 0, "收藏前的历史不补发");
  const ids: string[] = []; let cursor: { at: string; id: string } | undefined;
  do {
    const page = await notifications(a.user.id, cursor);
    ids.push(...page.rows.filter(row => row.kind === "github_release").map(row => row.id));
    cursor = page.nextCursor ? JSON.parse(Buffer.from(page.nextCursor, "base64url").toString()) : undefined;
  } while (cursor);
  assert.equal(new Set(ids).size, 101);
  assert.equal(ids.length, 101);
  assert.equal((await notifications(a.user.id, undefined, [firstId])).rows[0].read, true);
  const history = await updateHistory(plugin.id);
  assert.equal(history.rows.length, 25); assert.ok(history.nextCursor);
});

test("rate limits and network failures preserve history and pagination checkpoints", async () => {
  const id = `github:${plugin.id}:90000001`;
  const before = await archivedUpdate(id);
  assert.ok(before);
  const limited = await syncPluginUpdates({ fetch: async () => new Response("", { status: 429, headers: { "Retry-After": "60" } }), repositories: [repository], force: true });
  assert.equal(limited.deferred, true);
  const paused = await syncPluginUpdates({ fetch: async () => { throw new Error("must not fetch during cooldown"); }, repositories: [repository], force: true });
  assert.equal(paused.requests, 0);
  await database().delete(updateSyncState).where(eq(updateSyncState.repository, "_github_cooldown"));
  await database().update(updateSyncState).set({ nextPage: 3 }).where(eq(updateSyncState.repository, repository));
  const failed = await syncPluginUpdates({ fetch: async () => { throw new Error("network"); }, repositories: [repository], force: true });
  assert.equal(failed.failed, 1);
  assert.equal((await database().select().from(updateSyncState).where(eq(updateSyncState.repository, repository)))[0].nextPage, 3);
  assert.deepEqual(await archivedUpdate(id), before);
  let privateRequests = 0;
  const hidden = await syncPluginUpdates({ fetch: async () => { privateRequests++; return Response.json({ private: true }); }, repositories: [repository], force: true });
  assert.equal(hidden.failed, 1); assert.equal(privateRequests, 1, "private repositories never reach release collection");
});

test("GitHub sync locks per repository without holding a transaction open over network I/O", async () => {
  await database().delete(updateSyncState).where(inArray(updateSyncState.repository, [repository, "_github_cooldown"]));
  let releaseFetch!: () => void;
  let enteredFetch!: () => void;
  const inFetch = new Promise<void>(resolve => { enteredFetch = resolve; });
  const gate = new Promise<void>(resolve => { releaseFetch = resolve; });
  const firstRun = syncPluginUpdates({
    repositories: [repository],
    force: true,
    fetch: async (url) => {
      if (!new URL(String(url)).pathname.endsWith("/releases")) {
        enteredFetch();
        await gate;
        return Response.json({ private: false });
      }
      return Response.json([]);
    },
  });
  await inFetch;
  const idleTx = await database().execute(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and state = 'idle in transaction'`);
  assert.equal(Number(idleTx.rows[0]?.n ?? -1), 0, "network requests must not hold an open database transaction");
  const concurrent = await syncPluginUpdates({
    repositories: [repository],
    force: true,
    fetch: async () => { throw new Error("concurrent run must skip locked repository"); },
  });
  assert.equal(concurrent.requests, 0);
  releaseFetch();
  const completed = await firstRun;
  assert.equal(completed.failed, 0);
  assert.equal(completed.repositories, 1);
  const nextRun = await syncPluginUpdates({
    repositories: [repository],
    force: true,
    fetch: async (url) => Response.json(new URL(String(url)).pathname.endsWith("/releases") ? [] : { private: false }),
  });
  assert.equal(nextRun.repositories, 1, "advisory lock must be released cleanly after completion");
});

test("npm versions are archived independently and keep prior read state", async () => {
  const original = plugin.metrics.npm.version;
  try {
    for (const version of ["history-a-" + stamp, "history-b-" + stamp]) {
      plugin.metrics.npm.version = { version, publishedAt, lastSuccessAt: publishedAt };
      addedIds.push(`version:${plugin.id}:${version}`);
      await archivePublicVersions();
    }
    await deliverUpdates();
    const received = (await notifications(a.user.id, undefined, addedIds)).rows;
    assert.equal(received.length, 2);
    assert.ok(received.every(row => row.href === null && row.sourceUrl?.startsWith("https://www.npmjs.com/package/")));
  } finally { plugin.metrics.npm.version = original; }
});

test("announcements are atomic, audited, idempotent and retain delivered history after unfavoriting", async () => {
  const input = { pluginId: plugin.id, title: "重大功能更新", body: "新增批量导入功能，请升级后重新检查配置。", sourceUrl: "https://example.com/notes" };
  const key = randomUUID();
  const first = await publishAnnouncement(input, staff, key); addedIds.push(first.id);
  const second = await publishAnnouncement(input, staff, key);
  assert.equal(second.id, first.id);
  assert.equal((await database().select().from(adminAuditLog).where(eq(adminAuditLog.targetId, first.id))).length, 1);
  await assert.rejects(publishAnnouncement({ ...input, title: "不同标题" }, staff, key), /IDEMPOTENCY_CONFLICT/);
  await assert.rejects(publishAnnouncement({ ...input, pluginId: "not-public" }, staff, randomUUID()), /PLUGIN_NOT_PUBLISHED/);
  await assert.rejects(publishAnnouncement({ ...input, sourceUrl: "javascript:alert(1)" }, staff, randomUUID()));
  assert.equal((await notifications(a.user.id, undefined, [first.id])).rows.length, 1);
  await setFavorite(a.user.id, plugin.id, false);
  assert.equal((await notifications(a.user.id, undefined, [first.id])).rows.length, 1);
  const next = await publishAnnouncement({ ...input, title: "后续升级说明" }, staff, randomUUID()); addedIds.push(next.id);
  assert.equal((await notifications(a.user.id, undefined, [next.id])).rows.length, 0);
  assert.equal((await notifications(b.user.id, undefined, [next.id])).rows.length, 1);
  await database().update(adminUser).set({ status: "disabled" }).where(eq(adminUser.id, staff.id));
  await assert.rejects(publishAnnouncement(input, staff, randomUUID()), /AUTH_REQUIRED/);
});


test("unpublished updates stay out of public history and private notifications", async () => {
  const id = "announcement:" + randomUUID(); addedIds.push(id);
  await database().insert(pluginUpdates).values({ id, pluginId: "not-public", kind: "announcement", title: "草稿不可见", body: "这条未发布内容不能出现在消息中心。" });
  await database().insert(updateDeliveries).values({ userId: a.user.id, updateId: id });
  assert.equal((await notifications(a.user.id, undefined, [id])).rows.length, 0);
  assert.ok(!(await updateHistory(undefined)).rows.some(row => row.id === id));
});
