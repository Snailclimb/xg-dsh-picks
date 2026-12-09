import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import type { AccountSession, CommunityFeed } from "../../src/lib/community";
import { closeDatabase, database } from "../../src/server/community/db";
import { user } from "../../src/server/community/auth-schema";
import { approveFixtureComment, assertTestEnvironment, makeTestUser, testSessions } from "./test-sessions";

test("signed-in members can change the public profile on existing comments and restore a provider avatar", async () => {
  const origin = assertTestEnvironment();
  const auth = await testSessions();
  const owner = await makeTestUser(auth, "原昵称");
  const another = await makeTestUser(auth, "另一位成员");
  const cookie = owner.login.headers.get("cookie")!;
  const image = "https://avatars.githubusercontent.com/u/123456?v=4";
  const joinedAt = new Date("2024-04-05T16:30:00.000Z");
  const pluginPath = "/api/plugins/featherhunter-dsh-prompt";
  const edit = (input: unknown, headers?: HeadersInit) => fetch(origin + "/api/account/profile", {
    method: "PATCH", body: JSON.stringify(input), headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie, ...headers },
  });

  try {
    await database().update(user).set({ image, createdAt: joinedAt }).where(eq(user.id, owner.user.id));
    const comment = await fetch(origin + pluginPath + "/comments", {
      method: "POST", body: JSON.stringify({ body: "资料编辑测试" }),
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie, "Idempotency-Key": randomUUID() },
    });
    assert.equal(comment.status, 201);
    const { id } = await comment.json();
    await approveFixtureComment(id);

    assert.equal((await edit({ name: "新昵称" }, { Cookie: "" })).status, 401);
    assert.equal((await edit({ name: "新昵称" }, { Origin: "https://example.test" })).status, 403);
    assert.equal((await edit({ name: "新昵称" }, { "X-Account-Id": another.user.id })).status, 409);
    assert.equal((await edit({ avatarPreset: "https://example.test/avatar.png" })).status, 400);
    assert.equal((await edit({ name: "   " })).status, 400);
    assert.equal((await edit({ name: "甲".repeat(25) })).status, 400);

    const oldName = "已通过的昵称";
    await database().update(user).set({ approvedNickname: oldName }).where(eq(user.id, owner.user.id));
    const saved = await edit({ name: "  新昵称  ", avatarPreset: "cat" });
    assert.equal(saved.status, 200);
    const savedText = await saved.text();
    assert.doesNotMatch(savedText, /新昵称/);
    const nicknameReview = { status: "pending" };
    assert.deepEqual(JSON.parse(savedText), { name: oldName, image, avatarPreset: "cat", nicknameReview });

    const sessionRes = await fetch(origin + "/api/account/session", { headers: { Cookie: cookie } });
    const sessionText = await sessionRes.text();
    assert.doesNotMatch(sessionText, /新昵称/);
    const session: AccountSession = JSON.parse(sessionText);
    assert.equal(session.viewer?.id, owner.user.id);
    assert.equal(session.viewer?.name, oldName);
    assert.deepEqual(session.viewer?.nicknameReview, nicknameReview);
    assert.equal(session.viewer?.avatarPreset, "cat");
    assert.equal(session.viewer?.joinedAt, joinedAt.toISOString());
    const community: CommunityFeed = await (await fetch(origin + pluginPath + "/community")).json();
    const previous = community.comments.find(row => row.id === id);
    assert.equal(previous?.status, "visible");
    if (previous?.status !== "visible") throw new Error("Comment missing");
    assert.equal(previous.author.name, oldName);
    assert.equal(previous.author.avatarPreset, "cat");

    // Private requests must not leak through the replying member's activity.
    const reply = await fetch(origin + pluginPath + "/comments", {
      method: "POST", body: JSON.stringify({ body: "资料回复测试", replyToId: id }),
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: another.login.headers.get("cookie")!, "Idempotency-Key": randomUUID() },
    });
    assert.equal(reply.status, 201);
    const replyId = (await reply.json()).id;
    const activity = await fetch(origin + "/api/account/activity?tab=comments", { headers: another.login.headers });
    assert.equal(activity.status, 200);
    assert.equal((await activity.json()).rows.find((row: { id: string }) => row.id === replyId).replyTo, oldName);
    const located = await fetch(origin + "/api/comments/" + id + "/discussion");
    assert.equal(located.status, 200);
    assert.equal((await located.json()).thread.author.name, oldName);

    const preset = await edit({ avatarPreset: "cactus" });
    assert.equal(preset.status, 200);
    assert.equal((await preset.json()).avatarPreset, "cactus");
    assert.equal((await edit({ avatarPreset: "dicebear1:sprout:happy:unknown" })).status, 400);

    const customAvatar = "dicebear1:cactus:wink:mint";
    const custom = await edit({ avatarPreset: customAvatar });
    assert.equal(custom.status, 200);
    assert.deepEqual(await custom.json(), { name: oldName, image, avatarPreset: customAvatar, nicknameReview });
    const refreshed: AccountSession = await (await fetch(origin + "/api/account/session", { headers: { Cookie: cookie } })).json();
    assert.equal(refreshed.viewer?.avatarPreset, customAvatar);
    const refreshedCommunity: CommunityFeed = await (await fetch(origin + pluginPath + "/community")).json();
    const refreshedComment = refreshedCommunity.comments.find(row => row.id === id);
    assert.equal(refreshedComment?.status, "visible");
    if (refreshedComment?.status !== "visible") throw new Error("Comment missing");
    assert.equal(refreshedComment.author.avatarPreset, customAvatar);

    const restored = await edit({ avatarPreset: null });
    assert.equal(restored.status, 200);
    assert.deepEqual(await restored.json(), { name: oldName, image, nicknameReview });
    const [identity] = await database().select().from(user).where(eq(user.id, owner.user.id));
    assert.equal(identity.name, "原昵称");
    assert.equal(identity.image, image);
  } finally {
    await auth.deleteUser(owner.user.id);
    await auth.deleteUser(another.user.id);
    await closeDatabase();
  }
});
