import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { closeDatabase, database } from "../../src/server/community/db";
import { account, session, user, wechatChallenge, wechatLoginCode, wechatLimit } from "../../src/server/community/schema";
import { browserKey } from "../../src/server/community/wechat-store";
import { exchangeGithubIdentity, getGithubLink } from "../../src/server/community/github-link";
import { loginProviders, wechatLoginConfig, wechatWebhookConfig } from "../../src/server/community/wechat-config";
import { defaultWechatProfile } from "../../src/server/community/wechat-profile";
import { decrypt, signature, xmlFields } from "../../src/server/community/wechat-protocol";
import { receiveWechatWebhook } from "../../src/server/community/wechat-webhook";
import { approveFixtureComment, assertTestEnvironment, makeTestUser, testSessions } from "./test-sessions";

const origin = assertTestEnvironment();
const pluginId = "featherhunter-dsh-prompt";
const appId = process.env.WECHAT_APP_ID!;
const aes = Buffer.from(process.env.WECHAT_ENCODING_AES_KEY! + "=", "base64");
const token = process.env.WECHAT_WEBHOOK_TOKEN!;
const props = { appId, aesKey: aes, token };
const webhook = "/api/wechat/webhook";
const api = "/api/auth/wechat";
let messageId = BigInt(Date.now()) * BigInt(1000);
const discussion = "33333333-3333-4333-8333-333333333333";
const destination = { kind: "plugin", pluginId, directory: "?page=2&q=Zotero", section: "comments", discussion, reply: discussion };
const prefix = randomUUID().slice(0, 8);

const fixtureUsers = new Set<string>();
after(async () => {
  try {
    for (const id of fixtureUsers) await database().delete(user).where(eq(user.id, id));
  } finally {
    await closeDatabase();
  }
});

class Browser {
  constructor(readonly cookies = new Map<string, string>()) {}
  clone() { return new Browser(new Map(this.cookies)); }
  cookieHeader() { return [...this.cookies].map(([key, value]) => key + "=" + value).join("; "); }
  absorb(headers: Headers) {
    for (const value of headers.getSetCookie()) {
      const [pair] = value.split(";");
      const index = pair.indexOf("=");
      const key = pair.slice(0, index);
      const cookie = pair.slice(index + 1);
      if (!cookie || /max-age=0\b/i.test(value)) this.cookies.delete(key);
      else this.cookies.set(key, cookie);
    }
  }
  async send(path: string, method = "GET", body?: object, headers: Record<string, string> = {}) {
    const response = await fetch(origin + path, { method, redirect: "manual", headers: {
      ...(method === "GET" ? {} : { Origin: origin }), ...(body ? { "Content-Type": "application/json" } : {}),
      Cookie: this.cookieHeader(), ...headers,
    }, body: body && JSON.stringify(body) });
    this.absorb(response.headers);
    return response;
  }
}

function cipher(text: string, receiver = appId) {
  const data = Buffer.from(text);
  const header = Buffer.alloc(20, 0x16);
  header.writeUInt32BE(data.length, 16);
  const plain = Buffer.concat([header, data, Buffer.from(receiver)]);
  const count = 32 - plain.length % 32;
  const enc = createCipheriv("aes-256-cbc", aes, aes.subarray(0, 16));
  enc.setAutoPadding(false);
  return Buffer.concat([enc.update(Buffer.concat([plain, Buffer.alloc(count, count)])), enc.final()]).toString("base64");
}

function sign(parts: string[]) {
  return createHash("sha1").update([token, ...parts].sort().join("")).digest("hex");
}

function envelope(encrypted: string, timestamp = String(Math.floor(Date.now() / 1000)), nonce = "test123") {
  return new URLSearchParams({ timestamp, nonce, msg_signature: sign([timestamp, nonce, encrypted]) });
}

function event(content: string, sender: string, kind = "text") {
  return "<xml><ToUserName>gh_fixture</ToUserName><FromUserName>" + sender + "</FromUserName><CreateTime>"
    + Math.floor(Date.now() / 1000) + "</CreateTime><MsgType>" + kind + "</MsgType><MsgId>" + (++messageId)
    + "</MsgId>" + (kind === "event" ? "<Event>subscribe</Event>" : "<Content><![CDATA[" + content + "]]></Content>") + "</xml>";
}

async function deliver(raw: string, options: { receiver?: string; timestamp?: string; query?: URLSearchParams } = {}) {
  const encrypted = cipher(raw, options.receiver);
  const query = options.query ?? envelope(encrypted, options.timestamp);
  const started = Date.now();
  const response = await fetch(origin + webhook + "?" + query, { method: "POST", headers: { "Content-Type": "text/xml" },
    body: "<xml><Encrypt><![CDATA[" + encrypted + "]]></Encrypt></xml>" });
  assert.ok(Date.now() - started < 5000, "Webhook exceeded five seconds");
  return { status: response.status, raw: await response.text() };
}

function reply(value: { status: number; raw: string }) {
  assert.equal(value.status, 200, value.raw);
  const wrapper = xmlFields(value.raw);
  const payload = wrapper.get("Encrypt")!;
  assert.equal(wrapper.get("MsgSignature"), sign([wrapper.get("TimeStamp")!, wrapper.get("Nonce")!, payload]));
  return xmlFields(decrypt(props, payload)).get("Content")!;
}

async function must(pending: Response | Promise<Response>, status: number) {
  const result = await pending;
  const body = await result.json();
  assert.equal(result.status, status, JSON.stringify(body));
  return body;
}

async function create(browser: Browser, owner?: string, target: object = destination) {
  const result = await browser.send(api, "POST", owner ? { purpose: "link" } : { purpose: "login", destination: target },
    owner ? { "X-Account-Id": owner } : {});
  const body = await must(result, 201) as { id: string; code: string; expiresAt: string };
  assert.match(body.code, /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/);
  assert.ok(result.headers.getSetCookie().every(cookie => cookie.includes("HttpOnly") && cookie.includes("SameSite=Lax")));
  return { ...body, path: api + "/" + body.id };
}

async function signedIn(name: string) {
  const existing = await makeTestUser(await testSessions(), name);
  fixtureUsers.add(existing.user.id);
  const jar = new Browser(new Map(existing.login.cookies.map(cookie => [cookie.name, cookie.value])));
  return { ...existing, jar };
}

test("independent WeChat crypto vector, URL verification, payload limits, duplicate delivery and text takeover", async () => {
  const encrypted = "saL6AkvhSF+7EbdOlCq5Wl5A5cXHMddS+2EO4eWkDZ4a/raheQFcclTjHFZ8CqXD4BsheeMWZBZC/MibZzrUUQ==";
  assert.equal(cipher("独立验证"), encrypted);
  assert.equal(decrypt(props, encrypted), "独立验证");
  assert.equal(signature("LocalProtocolTestOnly", "1794669248", "setup", ""), "147100f21dc22324a8f2bcbb0543d769ce405cb1");
  const query = envelope(encrypted);
  query.set("echostr", encrypted);
  assert.equal(await (await fetch(origin + webhook + "?" + query)).text(), "独立验证");
  const timestamp = query.get("timestamp")!;
  const plain = new URLSearchParams({ timestamp, nonce: "setup", echostr: "sample123", signature: sign([timestamp, "setup"]) });
  assert.equal(await (await fetch(origin + webhook + "?" + plain)).text(), "sample123");
  query.set("msg_signature", "0".repeat(40));
  assert.equal((await fetch(origin + webhook + "?" + query)).status, 403);
  const sender = "fixture_a_" + prefix;
  const raw = event("文档", sender);
  const first = await deliver(raw);
  assert.equal(reply(first), "模拟精确文档");
  assert.deepEqual(await deliver(raw), first);
  assert.equal(reply(await deliver(event("想看文档", sender))), "模拟文档");
  assert.equal(reply(await deliver(event("未配置关键词", sender))), "模拟默认");
  assert.equal(reply(await deliver(event("feedback", sender))), "模拟默认");
  assert.match(reply(await deliver(event("", sender, "event"))), /^模拟欢迎\n\n插件站验证码：\d{6}/);
  for (const bad of [
    await deliver(raw, { receiver: "wx1111111111111111" }),
    await deliver(raw, { timestamp: String(Math.floor(Date.now() / 1000) - 301) }),
    await deliver(raw, { query: new URLSearchParams() }),
    await deliver("<!DOCTYPE xml [<!ENTITY bad SYSTEM 'file:///unused'>]>" + raw),
    await deliver(raw.replace("<Content>", "<MsgType>text</MsgType><Content>")),
    await deliver(event("x".repeat(33_000), sender)),
  ]) assert.equal(bad.status, 403);
});

test("only configured exact keywords use images, preserving login codes and text fallbacks", async () => {
  const original = process.env.WECHAT_PASSIVE_REPLIES_JSON;
  const images = process.env.WECHAT_KEYWORD_IMAGES_JSON;
  const sender = "image_" + prefix;
  const send = async (xml: string) => {
    const encrypted = cipher(xml);
    const response = await receiveWechatWebhook(new Request(origin + webhook + "?" + envelope(encrypted), {
      method: "POST", body: "<xml><Encrypt>" + encrypted + "</Encrypt></xml>",
    }));
    assert.equal(response.status, 200);
    const raw = await response.text();
    const wrapper = xmlFields(raw);
    const payload = wrapper.get("Encrypt")!;
    assert.equal(wrapper.get("MsgSignature"), sign([wrapper.get("TimeStamp")!, wrapper.get("Nonce")!, payload]));
    return { raw, plain: decrypt(props, payload) };
  };
  const text = async (content: string) => {
    const fields = xmlFields((await send(event(content, sender))).plain);
    assert.equal(fields.get("MsgType"), "text");
    return fields.get("Content");
  };
  try {
    process.env.WECHAT_PASSIVE_REPLIES_JSON = JSON.stringify({ welcome: "欢迎", keywords: [
      { mode: "exact", keyword: "合作", reply: "原文字" },
      { mode: "contains", keyword: "合作", reply: "其他合作" },
      { mode: "exact", keyword: "验证码", reply: "保留指令" },
    ] });
    process.env.WECHAT_KEYWORD_IMAGES_JSON = JSON.stringify({ 合作: "media_fixture-123", 验证码: "reserved_fixture" });
    const sub = await send(event("", sender, "event"));
    const welcome = xmlFields(sub.plain).get("Content")!;
    assert.match(welcome, /^欢迎\n\n插件站验证码：\d{6}/);
    const xml = event(" 合作 ", sender);
    const image = await send(xml);
    assert.deepEqual(await send(xml), image);
    assert.match(image.plain, /<MsgType><!\[CDATA\[image\]\]><\/MsgType><Image><MediaId><!\[CDATA\[media_fixture-123\]\]><\/MediaId><\/Image><\/xml>$/);
    assert.doesNotMatch(image.plain, /<Content>|验证码/);
    assert.equal(await text("商务合作"), "其他合作");
    assert.equal(await text("登录 合作"), "请按网页提示发送完整口令。");
    const browser = new Browser();
    const challenge = await must(browser.send(api, "POST", { purpose: "login", method: "verification-code", destination }), 201);
    const verificationCode = welcome.match(/验证码：(\d{6})/)![1];
    await must(browser.send(api + "/" + challenge.id + "/complete", "POST", { verificationCode }), 200);
    fixtureUsers.add((await must(browser.send("/api/account/session"), 200)).viewer.id);
    for (const bad of ["{", '{"合作":"https://example.invalid/image"}', "null"]) {
      process.env.WECHAT_KEYWORD_IMAGES_JSON = bad;
      assert.equal(await text("合作"), "原文字");
    }
    assert.match((await text("验证码"))!, /^插件站验证码：\d{6}/);
  } finally {
    if (original === undefined) delete process.env.WECHAT_PASSIVE_REPLIES_JSON;
    else process.env.WECHAT_PASSIVE_REPLIES_JSON = original;
    if (images === undefined) delete process.env.WECHAT_KEYWORD_IMAGES_JSON;
    else process.env.WECHAT_KEYWORD_IMAGES_JSON = images;
  }
});

test("signed WeChat login preserves destination, sets a Better Auth session once, then reuses the same community user", async () => {
  const browser = new Browser();
  const challenge = await create(browser);
  assert.deepEqual(Object.keys(await must(browser.send(challenge.path), 200)).sort(), ["expiresAt", "status"]);
  assert.equal((await new Browser().send(challenge.path)).status, 404);
  assert.equal((await browser.send(challenge.path + "/complete", "POST", {}, { Origin: "https://invalid.example" })).status, 403);
  assert.equal((await browser.send("/api/auth/internal/complete-wechat", "POST", { id: challenge.id })).status, 404);
  const sender = "fixture_login_" + prefix;
  assert.match(reply(await deliver(event(challenge.code.slice(0, 4).toLowerCase() + " " + challenge.code.slice(4), sender))), /已确认登录/);
  assert.equal((await must(browser.send(challenge.path), 200)).status, "confirmed");
  assert.equal((await must(browser.send("/api/account/session"), 200)).viewer, null);
  const results = await Promise.all([browser.clone(), browser.clone()].map(async jar => ({ jar,
    response: await jar.send(challenge.path + "/complete", "POST", {}) })));
  const success = results.find(item => item.response.ok)!;
  assert.deepEqual(results.map(item => item.response.status).sort(), [200, 404]);
  const landing = new URL((await success.response.json()).destination, origin);
  assert.equal(landing.pathname, "/plugins/" + pluginId);
  assert.equal(landing.hash, "#comments");
  assert.equal(landing.searchParams.get("discussion"), discussion);
  assert.equal(landing.searchParams.get("reply"), discussion);
  assert.equal(landing.searchParams.get("page"), "2");
  const { viewer } = await must(success.jar.send("/api/account/session"), 200);
  fixtureUsers.add(viewer.id);
  const [member] = await database().select().from(user).where(eq(user.id, viewer.id));
  assert.equal(member.emailVerified, false);
  assert.match(member.email, /@wechat\.invalid$/);
  assert.equal(viewer.name, defaultWechatProfile(viewer.id).name);
  assert.equal(member.name, viewer.name);
  assert.match(viewer.image, /^\/community-avatars\/[a-z]+-original\.svg$/);
  const avatar = await success.jar.send(viewer.image);
  assert.equal(avatar.status, 200);
  assert.match(avatar.headers.get("Content-Type") ?? "", /^image\/svg\+xml/);
  await avatar.body?.cancel();
  assert.equal(Object.keys(viewer).includes("email"), false);
  const headers = { "X-Account-Id": viewer.id };
  await must(success.jar.send("/api/account/favorites/" + pluginId, "PUT", { saved: true }, headers), 200);
  await must(success.jar.send("/api/plugins/" + pluginId + "/rating", "PUT", { value: 4, used: true }, headers), 200);
  const review = await must(success.jar.send("/api/plugins/" + pluginId + "/comments", "POST", { body: "本地合成验收评论", experience: "used" },
    { ...headers, "Idempotency-Key": randomUUID() }), 201);
  assert.ok(review.comment ?? review.id ?? review);
  await must(success.jar.send("/api/auth/sign-out", "POST", {}, headers), 200);
  assert.equal((await must(success.jar.send("/api/account/session"), 200)).viewer, null);
  const another = new Browser();
  const second = await create(another, undefined, { kind: "feedback", pluginId, resume: discussion });
  await deliver(event("登录 " + second.code, sender));
  const resumed = await must(another.send(second.path + "/complete", "POST", {}), 200);
  const url = new URL(resumed.destination, origin);
  assert.equal(url.pathname, "/submit");
  assert.equal(url.searchParams.get("resume"), discussion);
  const restored = await must(another.send("/api/account/session"), 200);
  assert.equal(restored.viewer.id, viewer.id);
  assert.equal(restored.viewer.name, viewer.name);
  assert.equal(restored.viewer.image, viewer.image);
  assert.deepEqual(restored.favoriteIds, [pluginId]);
  assert.equal((await must(another.send("/api/plugins/" + pluginId + "/me"), 200)).rating, 4);
  assert.equal((await must(another.send("/api/account/activity?tab=comments", "GET", undefined, headers), 200)).rows.length, 1);
});

test("legacy WeChat profiles have the same defaults in the account and existing discussions", async () => {
  const { jar, user: member } = await signedIn("公众号用户");
  await database().update(user).set({ email: randomUUID() + "@wechat.invalid" }).where(eq(user.id, member.id));
  const { jar: other } = await signedIn("测试回帖成员");
  const comments = "/api/plugins/" + pluginId + "/comments";
  const feed = "/api/plugins/" + pluginId + "/community";
  const patch = (input: object) => must(jar.send("/api/account/profile", "PATCH", input), 200);
  const post = (browser: Browser, input: object) => must(browser.send(comments, "POST", input,
    { "Idempotency-Key": randomUUID() }), 201);
  const root = await post(jar, { body: "旧账号资料测试" });
  await approveFixtureComment(root.id);
  const response = await post(other, { body: "回复旧账号", replyToId: root.id });
  await approveFixtureComment(response.id);

  const { viewer } = await must(jar.send("/api/account/session"), 200);
  assert.equal(viewer.name, defaultWechatProfile(member.id).name);
  assert.match(viewer.image, /^\/community-avatars\/[a-z]+-original\.svg$/);
  const thread = async () => (await must(jar.send(feed), 200)).comments.find((row: { id: string }) => row.id === root.id);
  const original = await thread();
  assert.equal(original.author.name, viewer.name);
  assert.equal(original.author.image, viewer.image);
  assert.deepEqual(original.replies[0].replyTo, { id: root.id, name: viewer.name });

  const edited = await patch({ name: "自选昵称", avatarPreset: "cactus" });
  const nicknameReview = { status: "pending" };
  assert.deepEqual(edited, { name: viewer.name, image: viewer.image, avatarPreset: "cactus", nicknameReview });
  const refreshed = await thread();
  assert.equal(refreshed.author.name, edited.name);
  assert.equal(refreshed.author.avatarPreset, "cactus");
  assert.deepEqual(refreshed.replies[0].replyTo, { id: root.id, name: edited.name });
  assert.deepEqual(await patch({ avatarPreset: null }), { name: edited.name, image: viewer.image, nicknameReview });
});

test("subscriber verification codes preserve welcome, deduplicate, rotate, expire and can create only one session", async () => {
  const sender = "otp_" + prefix;
  const subscribed = event("", sender, "event");
  const first = await deliver(subscribed);
  assert.deepEqual(await deliver(subscribed), first);
  const welcome = reply(first);
  assert.ok(welcome.includes("模拟欢迎"));
  const extract = (message: string) => {
    const digits = message.match(/验证码：(\d{6})/)?.[1];
    assert.ok(digits);
    return digits;
  };
  const old = extract(welcome);
  const refreshed = extract(reply(await deliver(event("登录", sender))));
  assert.notEqual(old, refreshed);
  const other = new Browser();
  const browser = new Browser();
  async function attempt(jar: Browser) {
    const result = await must(jar.send(api, "POST", { purpose: "login", method: "verification-code", destination }), 201);
    assert.equal(result.code, undefined);
    return api + "/" + result.id + "/complete";
  }
  const path = await attempt(browser);
  const otherPath = await attempt(other);
  assert.equal((await must(browser.send(path, "POST", { verificationCode: old }), 400)).error, "WECHAT_LOGIN_CODE_INVALID");
  const results = await Promise.all([{ jar: browser, endpoint: path }, { jar: other, endpoint: otherPath }].map(async ({ jar, endpoint }) => {
    return { jar, status: (await jar.send(endpoint, "POST", { verificationCode: refreshed })).status };
  }));
  assert.deepEqual(results.map(result => result.status).sort(), [200, 400]);
  const successful = results.find(result => result.status === 200)!;
  fixtureUsers.add((await must(successful.jar.send("/api/account/session"), 200)).viewer.id);
  const expired = extract(reply(await deliver(event("验证码", sender))));
  await database().update(wechatLoginCode).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(wechatLoginCode.openId, sender));
  const retry = new Browser();
  const retryPath = await attempt(retry);
  for (let i = 0; i < 5; i++) {
    assert.equal((await must(retry.send(retryPath, "POST", { verificationCode: expired }), 400)).error, "WECHAT_LOGIN_CODE_INVALID");
  }
  assert.equal((await retry.send(retryPath, "POST", { verificationCode: expired })).status, 429);
});

test("profile verification codes link to the current account and can then sign in to it", async () => {
  const { jar, user: member } = await signedIn("Profile code binding");
  const headers = { "X-Account-Id": member.id };
  const sender = "profile_code_" + prefix;
  const link = { purpose: "link", method: "verification-code" };
  const login = { purpose: "login", method: "verification-code", destination };
  const issue = async () => {
    const code = reply(await deliver(event("验证码", sender))).match(/验证码：(\d{6})/)?.[1];
    assert.ok(code);
    return { verificationCode: code };
  };
  const challenge = await must(jar.send(api, "POST", link, headers), 201);
  assert.equal(challenge.code, undefined);
  const path = api + "/" + challenge.id + "/complete";
  const first = await issue();
  assert.equal((await must(jar.send(path, "POST", first), 409)).error, "ACCOUNT_CHANGED");
  await must(jar.send(path, "POST", first, headers), 200);
  const profile = await must(jar.send("/api/account/session"), 200);
  assert.equal(profile.viewer.id, member.id);
  assert.equal(profile.loginMethods.wechat, true);

  const other = await signedIn("Separate profile");
  const otherHeaders = { "X-Account-Id": other.user.id };
  const conflict = await must(other.jar.send(api, "POST", link, otherHeaders), 201);
  assert.equal((await must(other.jar.send(api + "/" + conflict.id + "/complete", "POST", await issue(), otherHeaders), 409)).error,
    "IDENTITY_ALREADY_LINKED");
  assert.equal((await must(other.jar.send("/api/account/session"), 200)).loginMethods.wechat, false);

  const guest = new Browser();
  const signin = await must(guest.send(api, "POST", login), 201);
  const signInPath = api + "/" + signin.id + "/complete";
  assert.equal((await must(guest.send(signInPath, "POST", first), 400)).error, "WECHAT_LOGIN_CODE_INVALID");
  await must(guest.send(signInPath, "POST", await issue()), 200);
  assert.equal((await must(guest.send("/api/account/session"), 200)).viewer.id, member.id);
});

test("both link directions require the original fresh session and keep conflicting identities separate", async () => {
  const { jar, user: member } = await signedIn("Fixture GitHub");
  await database().insert(account).values({ providerId: "github", accountId: String(messageId++), userId: member.id });
  const challenge = await create(jar, member.id);
  const sender = "fixture_link_" + prefix;
  await deliver(event(challenge.code, sender));
  assert.equal((await must(jar.send(challenge.path), 200)).status, "pending");
  const delivered = await deliver(event("绑定 " + challenge.code, sender));
  const confirmation = reply(delivered).match(/：([A-Z2-9]{8})。/)?.[1];
  assert.ok(confirmation);
  assert.equal((await must(jar.send(challenge.path), 200)).status, "confirmed");
  assert.equal((await must(jar.send("/api/account/session"), 200)).loginMethods.wechat, false);
  assert.equal(await must(jar.send(challenge.path + "/complete", "POST", { confirmation: confirmation === "AAAAAAAA" ? "BBBBBBBB" : "AAAAAAAA" }, { "X-Account-Id": member.id }), 400).then(data => data.error), "WECHAT_CONFIRMATION_INVALID");
  await must(jar.send(challenge.path + "/complete", "POST", { confirmation }, { "X-Account-Id": member.id }), 200);
  assert.deepEqual((await must(jar.send("/api/account/session"), 200)).loginMethods, { github: true, wechat: true });

  const conflicting = await signedIn("Conflict");
  const attempt = await create(conflicting.jar, conflicting.user.id);
  const code = reply(await deliver(event("绑定 " + attempt.code, sender))).match(/：([A-Z2-9]{8})。/)?.[1];
  assert.ok(code);
  assert.equal((await must(conflicting.jar.send(attempt.path + "/complete", "POST", { confirmation: code },
    { "X-Account-Id": conflicting.user.id }), 409)).error, "IDENTITY_ALREADY_LINKED");

  const wechat = new Browser();
  const login = await create(wechat);
  await deliver(event("登录 " + login.code, "fixture_reverse_" + prefix));
  await must(wechat.send(login.path + "/complete", "POST", {}), 200);
  const owner = (await must(wechat.send("/api/account/session"), 200)).viewer.id;
  fixtureUsers.add(owner);
  const authorize = async () => new URL((await must(wechat.send("/api/account/link/github", "POST", {}, { "X-Account-Id": owner }), 200)).url);
  const cancelled = await authorize();
  const state = cancelled.searchParams.get("state")!;
  const cancelPath = "/api/auth/callback/github?" + new URLSearchParams({ state, error: "access_denied" });
  assert.match((await wechat.send(cancelPath)).headers.get("Location")!, /githubLink=cancelled$/);
  assert.match((await wechat.send(cancelPath)).headers.get("Location")!, /githubLink=failed$/);
  const started = await authorize();
  const callback = origin + "/api/auth/callback/github?" + new URLSearchParams({ state: started.searchParams.get("state")!, code: "fixture-code" });
  const forged = await getGithubLink(new Request(callback), async () => { throw new Error("No cookie must not exchange an OAuth code"); });
  assert.match(forged.headers.get("Location")!, /githubLink=failed$/);
  const githubId = String(messageId++);
  let exchange = false;
  const done = await getGithubLink(new Request(callback, { headers: { Cookie: wechat.cookieHeader() } }),
    async (input, verifier, credentials, redirect) => exchangeGithubIdentity(input, verifier, credentials, redirect, async (endpoint, init) => {
      exchange = true;
      if (String(endpoint).endsWith("access_token")) {
        assert.equal((init!.body as URLSearchParams).get("code"), "fixture-code");
        assert.equal(createHash("sha256").update(verifier).digest("base64url"), started.searchParams.get("code_challenge"));
        return Response.json({ access_token: "fixture-token", token_type: "bearer" });
      }
      assert.equal(String(endpoint), "https://api.github.com/user");
      return Response.json({ id: Number(githubId), email: member.email });
    }));
  assert.ok(exchange);
  assert.match(done.headers.get("Location")!, /githubLink=linked$/);
  const [binding] = await database().select().from(account).where(and(eq(account.providerId, "github"), eq(account.accountId, githubId)));
  assert.equal(binding.userId, owner);
  assert.equal(binding.accessToken, null);

  await database().update(session).set({ createdAt: new Date(Date.now() - 11 * 60_000) }).where(eq(session.userId, conflicting.user.id));
  assert.equal((await must(conflicting.jar.send(api, "POST", { purpose: "link" }, { "X-Account-Id": conflicting.user.id }), 403)).error,
    "RECENT_SIGN_IN_REQUIRED");
});

test("cancelled, expired and replaced challenges cannot revive across tabs and failed polling is limited", async () => {
  const browser = new Browser();
  const original = await create(browser);
  const otherTab = browser.clone();
  const second = await create(otherTab);
  const sender = "fixture_race_" + prefix;
  await must(browser.send(original.path, "DELETE"), 200);
  assert.match(reply(await deliver(event("登录 " + original.code, sender))), /无效或已过期/);
  assert.equal((await otherTab.send(original.path + "/complete", "POST", {})).status, 404);
  await database().update(wechatChallenge).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(wechatChallenge.id, second.id));
  assert.match(reply(await deliver(event("登录 " + second.code, sender))), /无效或已过期/);
  for (let i = 0; i < 60; i++) assert.equal((await otherTab.send(second.path)).status, 404);
  assert.equal((await otherTab.send(second.path)).status, 429);
  const unknownSecret = randomBytes(32).toString("base64url");
  const unknownBrowser = new Browser(new Map([["dsh_wechat_browser", unknownSecret]]));
  assert.equal((await unknownBrowser.send(second.path)).status, 404);
  const badKey = "poll:" + browserKey({ appId, hashKey: Buffer.from(process.env.WECHAT_CHALLENGE_SECRET!, "hex") }, unknownSecret);
  assert.deepEqual(await database().select().from(wechatLimit).where(eq(wechatLimit.key, badKey)), []);

  const githubTab = new Browser();
  const pending = await create(githubTab);
  const wechatTab = githubTab.clone();
  await deliver(event("登录 " + pending.code, sender));
  const oauth = await githubTab.send("/api/auth/sign-in/github", "POST", destination);
  const state = new URL((await must(oauth, 200)).url).searchParams.get("state")!;
  const cancelled = await githubTab.send("/api/auth/callback/github?" + new URLSearchParams({ state, error: "access_denied" }));
  assert.match(cancelled.headers.get("Location")!, /#comments$/);
  assert.equal((await wechatTab.send(pending.path + "/complete", "POST", {})).status, 404);

  const previous = new Browser();
  const latent = await create(previous);
  const { jar: current, user: active } = await signedIn("Switched account");
  for (const [key, value] of previous.cookies) current.cookies.set(key, value);
  await deliver(event("登录 " + latent.code, sender));
  assert.equal((await current.send(latent.path + "/complete", "POST", {})).status, 409);
  assert.equal((await must(current.send("/api/account/session"), 200)).viewer.id, active.id);
  await must(current.send("/api/auth/sign-out", "POST", {}, { "X-Account-Id": active.id }), 200);
  assert.equal((await previous.send(latent.path + "/complete", "POST", {})).status, 404);

  const flood = new Browser();
  for (let i = 0; i < 5; i++) await create(flood);
  assert.equal((await flood.send(api, "POST", { purpose: "login", destination })).status, 429);
  const afterLimit = await create(new Browser());
  const noisy = "fixture_noisy_" + prefix;
  for (let i = 0; i < 10; i++) await deliver(event("登录 AAAAAAAA", noisy));
  assert.match(reply(await deliver(event("登录 " + afterLimit.code, noisy))), /无效或已过期/);
});

test("43-character account keys may contain nonzero Base64 padding bits", () => {
  const original = process.env.WECHAT_ENCODING_AES_KEY;
  try {
    process.env.WECHAT_ENCODING_AES_KEY = "A".repeat(42) + "D";
    assert.deepEqual(wechatWebhookConfig()?.aesKey, Buffer.alloc(32));
    process.env.WECHAT_ENCODING_AES_KEY += "A";
    assert.equal(wechatWebhookConfig(), undefined);
  } finally {
    process.env.WECHAT_ENCODING_AES_KEY = original;
  }
});

test("switch, QR and provider availability are independent", async () => {
  assert.equal((await must(new Browser().send("/api/account/session"), 200)).loginProviders.wechat.name, "本地合成测试号");
  const initial = {
    qr: process.env.WECHAT_QR_PATH,
    github: process.env.GITHUB_CLIENT_ID,
    switchValue: process.env.WECHAT_LOGIN_ENABLED,
  };
  try {
    process.env.WECHAT_QR_PATH = "/wechat/does-not-exist.png";
    assert.equal(wechatLoginConfig(), undefined);
    assert.equal(loginProviders().github, true);
    process.env.WECHAT_QR_PATH = initial.qr;
    delete process.env.GITHUB_CLIENT_ID;
    assert.equal(loginProviders().github, false);
    assert.ok(loginProviders().wechat);
    process.env.WECHAT_LOGIN_ENABLED = "0";
    assert.equal(loginProviders().wechat, null);
    assert.ok(wechatWebhookConfig());
  } finally {
    process.env.WECHAT_QR_PATH = initial.qr;
    process.env.GITHUB_CLIENT_ID = initial.github;
    process.env.WECHAT_LOGIN_ENABLED = initial.switchValue;
  }
});
