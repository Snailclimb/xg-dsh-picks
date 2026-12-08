import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDatabase, database } from "../../src/server/community/db";
import { rateLimit } from "../../src/server/community/schema";
import { loginInput, targetLocation } from "../../src/server/community/login-destination";
import { assertTestEnvironment } from "./test-sessions";

const origin = assertTestEnvironment();
const pluginId = "featherhunter-dsh-prompt";

before(async () => { await database().delete(rateLimit); });
after(closeDatabase);

test("GitHub flow creates a scoped authorization URL and returns a cancelled request to the plugin", async () => {
  const signIn = await fetch(origin + "/api/auth/sign-in/github", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ pluginId, section: "comments", directory: "?category=writing&page=2&return=https://external.example/" }),
  });
  assert.equal(signIn.status, 200);
  const body = await signIn.json();
  assert.equal(body.redirect, false);
  const github = new URL(body.url);
  assert.equal(github.origin, "https://github.com");
  assert.equal(github.pathname, "/login/oauth/authorize");
  assert.equal(github.searchParams.get("redirect_uri"), origin + "/api/auth/callback/github");
  assert.deepEqual(new Set(github.searchParams.get("scope")?.split(/[ ,]+/)), new Set(["read:user", "user:email"]));
  assert.ok(github.searchParams.get("code_challenge"));
  const state = github.searchParams.get("state");
  assert.ok(state);
  const stateCookies = signIn.headers.getSetCookie();
  assert.ok(stateCookies.some((cookie) => /HttpOnly/i.test(cookie)));
  const callback = await fetch(origin + "/api/auth/callback/github?" + new URLSearchParams({
    state, error: "access_denied",
  }), {
    redirect: "manual",
    headers: { Cookie: stateCookies.map((cookie) => cookie.split(";")[0]).join("; ") },
  });
  assert.equal(callback.status, 302);
  const target = new URL(callback.headers.get("location")!, origin);
  assert.equal(target.origin, origin);
  assert.equal(target.pathname, "/plugins/" + pluginId);
  assert.equal(target.hash, "#comments");
  assert.equal(target.searchParams.get("return"), null);
  assert.equal(target.searchParams.get("category"), "writing");
  assert.equal(target.searchParams.get("page"), "2");
  assert.equal(target.searchParams.get("login"), "failed");
  assert.equal(target.searchParams.get("error"), "access_denied");
});

test("callback without a valid authorization state goes to the local login error page", async () => {
  const callback = await fetch(origin + "/api/auth/callback/github?error=access_denied", { redirect: "manual" });
  assert.equal(callback.status, 302);
  const target = new URL(callback.headers.get("location")!, origin);
  assert.equal(target.origin, origin);
  assert.equal(target.pathname, "/auth/error");
  assert.equal((await fetch(target)).status, 200);
});

test("favorites applies only to the successful home login destination", () => {
  const destination = loginInput.parse({ kind: "home", anchor: "plugins", savedAfterLogin: true,
    directory: "?q=tool&category=writing&sort=npm&page=2" });
  assert.deepEqual(targetLocation(destination), {
    path: "/?q=tool&category=writing&saved=1&sort=npm",
    anchor: "plugins",
    failurePath: "/?q=tool&category=writing&sort=npm&page=2",
  });
});

test("home, account and reply cancellation preserve only allowed return context", async () => {
  const discussion = "33333333-3333-4333-8333-333333333333";
  const destinations = [
    [{ kind: "home", directory: "?q=browser&category=writing&sort=npm&page=2&return=https://elsewhere.test", anchor: "plugins" },
      "/", "q=browser&category=writing&sort=npm&page=2", "#plugins"],
    [{ kind: "home", directory: "?q=browser&category=writing&sort=npm&page=2", anchor: "plugins", savedAfterLogin: true },
      "/", "q=browser&category=writing&sort=npm&page=2", "#plugins"],
    [{ kind: "account", tab: "comments" }, "/account", "tab=comments", ""],
    [{ kind: "support" }, "/support", "", "#requests"],
    [{ kind: "plugin", pluginId, directory: "?q=browser&page=2", section: "comments", discussion, reply: discussion },
      "/plugins/" + pluginId, "q=browser&page=2&discussion=" + discussion + "&reply=" + discussion, "#comments"],
    [{ kind: "feedback", pluginId, resume: discussion },
      "/submit", "type=correction&plugin=" + pluginId + "&resume=" + discussion, ""],
  ] as const;
  const send = (input: object) => fetch(origin + "/api/auth/sign-in/github", {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(input),
  });
  for (const [input, pathname, query, expectedHash] of destinations) {
    await database().delete(rateLimit);
    const result = await send(input);
    assert.equal(result.status, 200);
    const { url } = await result.json();
    const state = new URL(url).searchParams.get("state")!;
    const callback = await fetch(origin + "/api/auth/callback/github?" + new URLSearchParams({ state, error: "access_denied" }), {
      redirect: "manual", headers: { Cookie: result.headers.getSetCookie().map(cookie => cookie.split(";")[0]).join("; ") },
    });
    const target = new URL(callback.headers.get("location")!, origin);
    assert.equal(target.origin, origin);
    assert.equal(target.pathname, pathname);
    assert.equal(target.hash, expectedHash);
    assert.equal(target.searchParams.get("login"), "failed");
    for (const [key, value] of new URLSearchParams(query)) assert.equal(target.searchParams.get(key), value);
    assert.equal(target.searchParams.get("return"), null);
    assert.equal(target.searchParams.get("saved"), null);
  }
  for (const payload of [
    { kind: "home", anchor: "//elsewhere.test" },
    { kind: "home", anchor: "", directory: "", returnTo: "https://elsewhere.test" },
    { kind: "plugin", pluginId: "%2f%2felsewhere.test", section: "comments" },
    { kind: "account", tab: "../../external" },
    { kind: "feedback", pluginId: "unpublished-plugin" },
    { kind: "feedback", resume: "https://elsewhere.test" },
  ]) {
    const result = await send(payload);
    assert.ok([400, 404].includes(result.status));
  }
});
