import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { getAuth, postAuth } from "../../src/server/community/auth-routes";
import { user } from "../../src/server/community/auth-schema";
import { closeDatabase, database } from "../../src/server/community/db";
import { assertTestEnvironment } from "./test-sessions";

test("GitHub callback supplies default profile fields without publishing a nickname request or changing the linked email", async t => {
  const origin = assertTestEnvironment();
  const providerId = randomInt(10_000, 1_000_000_000);
  const email = randomUUID() + "@example.test";
  const avatar = "https://avatars.githubusercontent.com/u/" + providerId;
  let displayName: string | null = null;
  const http = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.origin === origin) return http(input, init);
    if (url.href === "https://github.com/login/oauth/access_token") {
      return Response.json({ access_token: randomUUID(), token_type: "bearer", scope: "read:user,user:email" });
    }
    if (url.href === "https://api.github.com/user") {
      return Response.json({ id: providerId, name: displayName, login: "fixture-member", avatar_url: avatar, email });
    }
    if (url.href === "https://api.github.com/user/emails") return Response.json([{ email, primary: true, verified: true }]);
    throw Error("Unexpected provider request");
  });

  async function login() {
    const start = await postAuth(new Request(origin + "/api/auth/sign-in/github", {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "account", tab: "profile" }),
    }));
    assert.equal(start.status, 200);
    const { url } = await start.json();
    const state = new URL(url).searchParams.get("state");
    assert.ok(state);
    const callback = await getAuth(new Request(origin + "/api/auth/callback/github?" + new URLSearchParams({ state, code: randomUUID() }), {
      headers: { Cookie: start.headers.getSetCookie().map(x => x.split(";")[0]).join("; ") },
    }));
    assert.equal(callback.status, 302);
    assert.equal(new URL(callback.headers.get("location")!, origin).pathname, "/account");
    return { Cookie: callback.headers.getSetCookie().map(x => x.split(";")[0]).join("; ") };
  }

  const db = database();
  let id: string | undefined;
  try {
    const headers = await login();
    const first = await (await http(origin + "/api/account/session", { headers })).json();
    assert.ok(first.viewer);
    id = first.viewer.id as string;
    assert.equal(first.loginProviders.github, true);
    assert.equal(first.viewer.name, "fixture-member");
    assert.equal(first.viewer.image, avatar);
    const submit = await http(origin + "/api/account/profile", {
      method: "PATCH", headers: { ...headers, Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "待审测试名字" }),
    });
    assert.equal(submit.status, 200);
    const receipt = await submit.text();
    assert.ok(!receipt.includes("待审测试名字"));
    assert.equal(JSON.parse(receipt).name, "fixture-member");

    const enable = await http(origin + "/api/account/public-profile", {
      method: "PATCH", headers: { ...headers, Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(enable.status, 200);
    const { href } = await enable.json();
    const page = await http(origin + href);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(html.includes("fixture-member"));
    assert.ok(html.includes(avatar));
    assert.ok(!html.includes("待审测试名字"));

    // A WeChat-first account keeps its original identity email when it later signs in with linked GitHub.
    const linkedEmail = randomUUID() + "@wechat.invalid";
    await db.update(user).set({ email: linkedEmail, emailVerified: false }).where(eq(user.id, id));
    displayName = "GitHub Display Name";
    const again = await login();
    const refreshed = await (await http(origin + "/api/account/session", { headers: again })).text();
    assert.ok(!refreshed.includes("待审测试名字"));
    const viewer = JSON.parse(refreshed).viewer;
    assert.equal(viewer.id, id);
    assert.equal(viewer.name, displayName);
    assert.equal(viewer.image, avatar);
    assert.equal(viewer.nicknameReview.status, "pending");
    const [stored] = await db.select({ email: user.email, verified: user.emailVerified }).from(user).where(eq(user.id, id));
    assert.deepEqual(stored, { email: linkedEmail, verified: false });
    await db.update(user).set({ approvedNickname: "已审昵称", profileAvatar: "cat" }).where(eq(user.id, id));
    const custom = await (await http(origin + "/api/account/session", { headers: again })).json();
    assert.equal(custom.viewer.name, "已审昵称");
    assert.equal(custom.viewer.avatarPreset, "cat");
  } finally {
    if (id) await db.delete(user).where(eq(user.id, id));
    await closeDatabase();
  }
});
