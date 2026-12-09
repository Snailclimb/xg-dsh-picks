import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { assertTestEnvironment } from "./test-sessions";
import { closeDatabase, database } from "../../src/server/community/db";
import { user } from "../../src/server/community/auth-schema";
import { comments, contributions, favorites, feedback, pluginListItems, pluginLists } from "../../src/server/community/schema";
import { feed } from "../../src/server/community/discussions";
import { sharedList } from "../../src/server/community/plugin-lists";
import {
  readPublicProfile,
  readPublicProfileActivityByPublicId,
  readPublicProfileCursor,
  readPublicProfileFavoritesByPublicId,
  setPublicProfileVisibility,
  type PublicCatalogView,
} from "../../src/server/community/public-profile";

const mockCatalog: PublicCatalogView = {
  publicCommunityPluginIds: ["plugin-a", "legacy-member-a", "plugin-b"],
  canonicalPluginId: (id: string) => (id === "legacy-member-a" ? "plugin-a" : id),
  publicPlugin: (id: string) => {
    const canonical = id === "legacy-member-a" ? "plugin-a" : id;
    if (canonical === "plugin-a") {
      return {
        id: "plugin-a", name: "插件 A", summary: "插件 A 简介", shortDescription: "插件 A 简短说明",
        category: "utility", author: "author-a", repositoryUrl: "https://github.com/example/plugin-a",
      } as ReturnType<PublicCatalogView["publicPlugin"]>;
    }
    if (canonical === "plugin-b") {
      return {
        id: "plugin-b", name: "插件 B", summary: "插件 B 简介", shortDescription: "插件 B 简短说明",
        category: "utility", author: "author-b", repositoryUrl: "https://github.com/example/plugin-b",
      } as ReturnType<PublicCatalogView["publicPlugin"]>;
    }
    return undefined;
  },
};

test("public profile opt-in lifecycle, privacy filtering, deep links and same-millisecond pagination", async () => {
  assertTestEnvironment();
  const db = database();
  const userId = randomUUID();
  const pendingNickname = "未审核的新昵称";
  const email = `public-profile-${userId}@example.test`;

  try {
    await db.insert(user).values({
      id: userId,
      name: "OAuth 原名",
      email,
      emailVerified: true,
      requestedNickname: pendingNickname,
      nicknameRequestId: randomUUID(),
      status: "active",
    });

    // 1. Turning on public profile generates a publicId without touching pending nickname review.
    const enabled = await setPublicProfileVisibility(userId, true);
    assert.equal(enabled.enabled, true);
    assert.ok(enabled.publicId);
    assert.equal(enabled.href, `/u/${enabled.publicId}`);

    const [afterEnable] = await db.select().from(user).where(eq(user.id, userId));
    assert.equal(afterEnable.requestedNickname, pendingNickname);
    assert.ok(afterEnable.nicknameRequestId);

    // 2. Seed same-millisecond contribution + comment, legacy suite component comment, hidden comment, and removed plugin records.
    const sameMoment = new Date("2026-12-08T10:00:00.500Z");
    const earlierMoment = new Date("2026-12-08T09:00:00.000Z");

    const fbPublic = randomUUID();
    const fbRemoved = randomUUID();
    await db.insert(feedback).values([
      {
        id: fbPublic,
        userId,
        kind: "submission",
        pluginId: null,
        input: { kind: "submission", repositoryUrl: "https://github.com/example/plugin-a", summary: "desc", subpath: "", npmPackage: null, evidence: "ok" },
        status: "resolved",
        submissionKey: randomUUID(),
        submissionHash: "hash-a",
        handledAt: sameMoment,
        operator: "tester",
        note: "accepted",
      },
      {
        id: fbRemoved,
        userId,
        kind: "submission",
        pluginId: null,
        input: { kind: "submission", repositoryUrl: "https://github.com/example/removed", summary: "desc", subpath: "", npmPackage: null, evidence: "ok" },
        status: "resolved",
        submissionKey: randomUUID(),
        submissionHash: "hash-removed",
        handledAt: sameMoment,
        operator: "tester",
        note: "accepted",
      },
    ]);

    await db.insert(contributions).values([
      { feedbackId: fbPublic, pluginId: "plugin-a", kind: "submission", evidence: "ok", acceptedAt: sameMoment },
      { feedbackId: fbRemoved, pluginId: "removed-plugin", kind: "submission", evidence: "ok", acceptedAt: sameMoment },
    ]);

    const visibleCommentId = randomUUID();
    const legacyCommentId = randomUUID();
    const hiddenCommentId = randomUUID();
    const removedPluginCommentId = randomUUID();

    await db.insert(comments).values([
      {
        id: visibleCommentId,
        pluginId: "plugin-b",
        userId,
        body: "同毫秒公开评论",
        experience: "used",
        status: "visible",
        submissionKey: randomUUID(),
        submissionHash: "c-hash-1",
        createdAt: sameMoment,
        updatedAt: sameMoment,
      },
      {
        id: legacyCommentId,
        pluginId: "legacy-member-a",
        userId,
        body: "旧套件组件下的评论",
        experience: null,
        status: "visible",
        submissionKey: randomUUID(),
        submissionHash: "c-hash-2",
        createdAt: earlierMoment,
        updatedAt: earlierMoment,
      },
      {
        id: hiddenCommentId,
        pluginId: "plugin-b",
        userId,
        body: "已被隐藏的评论",
        experience: null,
        status: "hidden",
        submissionKey: randomUUID(),
        submissionHash: "c-hash-3",
        createdAt: sameMoment,
        updatedAt: sameMoment,
      },
      {
        id: removedPluginCommentId,
        pluginId: "removed-plugin",
        userId,
        body: "已下架插件下的评论",
        experience: null,
        status: "visible",
        submissionKey: randomUUID(),
        submissionHash: "c-hash-4",
        createdAt: sameMoment,
        updatedAt: sameMoment,
      },
    ]);

    // 3. Read public profile: never leaks pending nickname, filters removed plugins and hidden comments.
    //    Favorites are hidden by default (neither list nor count is exposed).
    const profile = await readPublicProfile(enabled.publicId!, mockCatalog);
    assert.ok(profile);
    assert.notEqual(profile.profile.name, pendingNickname);
    assert.notEqual(profile.profile.name, "OAuth 原名");
    assert.deepEqual(profile.stats, { contributions: 1, comments: 2, lists: 0 });
    assert.equal(profile.favorites, null);
    assert.equal(await readPublicProfileFavoritesByPublicId(enabled.publicId!, undefined, mockCatalog), null);
    assert.equal(profile.activity.items.length, 3);

    // 3b. Three-state plugin lists & opt-in favorites.
    const linkOnlyToken = randomUUID();
    const listedToken = randomUUID();
    const removedOnlyToken = randomUUID();
    const linkOnlyListId = randomUUID();
    const listedListId = randomUUID();
    const removedOnlyListId = randomUUID();
    await db.insert(pluginLists).values([
      { id: linkOnlyListId, ownerId: userId, title: "仅持链接可见清单", shareToken: linkOnlyToken, listedOnProfile: false },
      { id: listedListId, ownerId: userId, title: "主页公开清单", shareToken: listedToken, listedOnProfile: true },
      { id: removedOnlyListId, ownerId: userId, title: "全部下架清单", shareToken: removedOnlyToken, listedOnProfile: true },
    ]);
    await db.insert(pluginListItems).values([
      { listId: linkOnlyListId, pluginId: "plugin-a", position: 0, note: "note" },
      { listId: listedListId, pluginId: "plugin-a", position: 0, note: "note a" },
      { listId: listedListId, pluginId: "legacy-member-a", position: 1, note: "dup canonical" },
      { listId: listedListId, pluginId: "plugin-b", position: 2, note: "note b" },
      { listId: removedOnlyListId, pluginId: "removed-plugin", position: 0, note: "gone" },
    ]);
    await db.insert(favorites).values([
      { userId, pluginId: "plugin-a", createdAt: earlierMoment },
      { userId, pluginId: "legacy-member-a", createdAt: sameMoment },
      { userId, pluginId: "removed-plugin", createdAt: sameMoment },
    ]);

    const linkOnlyShared = await sharedList(linkOnlyToken, mockCatalog as never);
    assert.ok(linkOnlyShared);
    assert.equal(linkOnlyShared.curator, null);

    const listedShared = await sharedList(listedToken, mockCatalog as never);
    assert.ok(listedShared?.curator);
    assert.equal(listedShared.curator.profileHref, enabled.href);

    await setPublicProfileVisibility(userId, { showFavorites: true });
    const profileWithStage2 = await readPublicProfile(enabled.publicId!, mockCatalog);
    assert.ok(profileWithStage2);
    assert.deepEqual(profileWithStage2.stats, { contributions: 1, comments: 2, lists: 1, favorites: 1 });
    assert.equal(profileWithStage2.lists.length, 1);
    assert.equal(profileWithStage2.lists[0].title, "主页公开清单");
    assert.equal(profileWithStage2.lists[0].count, 2);
    assert.deepEqual(profileWithStage2.favorites?.items.map(i => i.pluginId), ["plugin-a"]);

    const favPage = await readPublicProfileFavoritesByPublicId(enabled.publicId!, undefined, mockCatalog);
    assert.deepEqual(favPage?.items.map(i => i.pluginId), ["plugin-a"]);

    await setPublicProfileVisibility(userId, { showFavorites: false });
    assert.equal(await readPublicProfileFavoritesByPublicId(enabled.publicId!, undefined, mockCatalog), null);

    // Same-millisecond ordering: contribution ('contribution') before comment ('comment') in DESC source order.
    assert.equal(profile.activity.items[0].kind, "contribution");
    assert.equal(profile.activity.items[0].id, fbPublic);
    assert.equal(profile.activity.items[1].kind, "comment");
    assert.equal(profile.activity.items[1].id, visibleCommentId);
    assert.equal(profile.activity.items[2].kind, "comment");
    assert.equal(profile.activity.items[2].id, legacyCommentId);
    assert.equal(profile.activity.items[2].href, `/plugins/plugin-a?component=legacy-member-a&discussion=${legacyCommentId}#comments`);

    // 4. Cursor pagination across same-millisecond boundary does not duplicate or skip items.
    const cursorAfterFirst = Buffer.from(JSON.stringify({
      at: sameMoment.toISOString(),
      source: "contribution",
      id: fbPublic,
    })).toString("base64url");
    const page2 = await readPublicProfileActivityByPublicId(enabled.publicId!, readPublicProfileCursor(cursorAfterFirst), mockCatalog);
    assert.ok(page2);
    assert.deepEqual(page2.items.map(item => item.id), [visibleCommentId, legacyCommentId]);

    // 5. Discussion feed includes profileHref when enabled.
    const discussionWhenPublic = await feed("plugin-b");
    const rowPublic = discussionWhenPublic.comments.find(c => c.id === visibleCommentId);
    assert.equal(rowPublic?.status, "visible");
    if (rowPublic?.status === "visible") {
      assert.equal(rowPublic.author.profileHref, enabled.href);
    }

    // 6. Disabling public profile immediately revokes profile page, cursor pagination, and comment profileHref.
    const disabled = await setPublicProfileVisibility(userId, false);
    assert.deepEqual(disabled, { enabled: false, publicId: null, href: null, showFavorites: false });
    assert.equal(await readPublicProfile(enabled.publicId!, mockCatalog), null);
    assert.equal(await readPublicProfileActivityByPublicId(enabled.publicId!, readPublicProfileCursor(cursorAfterFirst), mockCatalog), null);

    const discussionWhenDisabled = await feed("plugin-b");
    const rowDisabled = discussionWhenDisabled.comments.find(c => c.id === visibleCommentId);
    assert.equal(rowDisabled?.status, "visible");
    if (rowDisabled?.status === "visible") {
      assert.equal(rowDisabled.author.profileHref, undefined);
    }

    // 7. Re-enabling preserves the same publicId, while suspending hides the profile and comment link.
    const reenabled = await setPublicProfileVisibility(userId, true);
    assert.equal(reenabled.publicId, enabled.publicId);
    await db.update(user).set({ status: "suspended", suspendedAt: new Date() }).where(eq(user.id, userId));
    assert.equal(await readPublicProfile(enabled.publicId!, mockCatalog), null);
    assert.equal(await readPublicProfileActivityByPublicId(enabled.publicId!, undefined, mockCatalog), null);
    const discussionWhenSuspended = await feed("plugin-b");
    const rowSuspended = discussionWhenSuspended.comments.find(c => c.id === visibleCommentId);
    assert.equal(rowSuspended?.status, "visible");
    if (rowSuspended?.status === "visible") {
      assert.equal(rowSuspended.author.profileHref, undefined);
    }
  } finally {
    await db.delete(user).where(eq(user.id, userId));
    await closeDatabase();
  }
});
