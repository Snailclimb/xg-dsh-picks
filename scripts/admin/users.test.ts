import assert from "node:assert/strict";
import test from "node:test";
import { loginFailureText } from "../../src/lib/community";
import { isSuspendedAccountError } from "../../src/server/community/account-status";
import { validAdminPassword, validAdminUsername } from "../../src/server/admin/config";
import { safeAdminListPath } from "../../src/server/admin/nav";
import { decodeSiteUserCursor, encodeSiteUserCursor } from "../../src/server/admin/site-users";
import { decodeStaffCursor, encodeStaffCursor } from "../../src/server/admin/staff-admin";
import { newSetupToken, setupDigest } from "../../src/server/admin/setup";
import { assertSafeStage3TestDatabaseUrl } from "./test-db-guard";

test("suspended login failures get a controlled message on every destination", () => {
  assert.equal(loginFailureText("ACCOUNT_SUSPENDED"), "该账号已停用，请联系管理员。");
  assert.equal(loginFailureText(null, "登录未完成，请重试。"), "登录未完成，请重试。");
  assert.equal(loginFailureText("access_denied", "登录已取消。"), "登录已取消。");
});

test("the session trigger error maps to the controlled suspension code", () => {
  assert.equal(isSuspendedAccountError({ code: "P0001", message: "community_account_suspended" }), true);
  assert.equal(isSuspendedAccountError({ cause: { cause: { message: "community_account_suspended" } } }), true);
  assert.equal(isSuspendedAccountError({ code: "23503", message: "foreign key" }), false);
  assert.equal(isSuspendedAccountError(new Error("unrelated")), false);
});

test("admin usernames and passwords follow the console bounds", () => {
  assert.equal(validAdminUsername("admin.01"), true);
  assert.equal(validAdminUsername("Admin"), false);
  assert.equal(validAdminPassword("short"), false);
  assert.equal(validAdminPassword("123456789012"), true);
  assert.equal(validAdminPassword("x".repeat(129)), false);
});

test("user list return paths keep only the tab, filters and cursor", () => {
  const path = "/admin/users?tab=staff&q=admin&status=active&method=github&cursor=abc&evil=1";
  assert.equal(safeAdminListPath(path, "/admin/users"), "/admin/users?q=admin&status=active&cursor=abc&tab=staff&method=github");
  const longSearch = "/admin/users?q=" + encodeURIComponent("测".repeat(80)) + "&cursor=abc&tab=site";
  assert.equal(safeAdminListPath(longSearch, "/admin/users"), longSearch);
  assert.equal(safeAdminListPath("https://evil.example/admin/users", "/admin/users"), "/admin/users");
  assert.equal(safeAdminListPath("/admin/users/site/abc", "/admin/users"), "/admin/users");
});

test("plugin list return paths retain filters, sort and loaded batches", () => {
  const path = "/admin/plugins?q=agent&status=all&sort=stars&page=3&evil=1";
  assert.equal(safeAdminListPath(path, "/admin/plugins"), "/admin/plugins?q=agent&status=all&page=3&sort=stars");
});

test("site user and staff cursors round-trip and reject junk", () => {
  const createdAt = new Date("2026-11-15T04:00:00.000Z");
  const id = "5b0e8a2a-1c3d-4f5e-8a9b-0c1d2e3f4a5b";
  const siteCursor = { time: "2026-11-15 04:00:00.123456", id };
  assert.deepEqual(decodeSiteUserCursor(encodeSiteUserCursor(siteCursor)), siteCursor);
  assert.deepEqual(decodeStaffCursor(encodeStaffCursor({ createdAt, id })), { createdAt, id });
  assert.equal(decodeSiteUserCursor("not-base64"), null);
  assert.equal(decodeSiteUserCursor(Buffer.from(JSON.stringify(["2026-11-15T04:00:00.000Z", id])).toString("base64url")), null);
  assert.equal(decodeStaffCursor(Buffer.from(JSON.stringify(["2026-11-15T04:00:00.000Z", "nope"])).toString("base64url")), null);
});

test("setup tokens are high entropy and only their keyed digest is stable", () => {
  const previous = process.env.ADMIN_AUTH_SECRET;
  process.env.ADMIN_AUTH_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef";
  try {
    const first = newSetupToken();
    const second = newSetupToken();
    assert.match(first, /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(first, second);
    assert.match(setupDigest(first), /^[a-f0-9]{64}$/);
    assert.equal(setupDigest(first), setupDigest(first));
    assert.notEqual(setupDigest(first), setupDigest(second));
    assert.equal(setupDigest(first).includes(first), false);
  } finally {
    if (previous === undefined) delete process.env.ADMIN_AUTH_SECRET;
    else process.env.ADMIN_AUTH_SECRET = previous;
  }
});

test("stage 3 destructive tests require their own loopback database", () => {
  const previous = process.env.STAGE3_TEST_ALLOW_RESET;
  process.env.STAGE3_TEST_ALLOW_RESET = "1";
  try {
    assert.deepEqual(assertSafeStage3TestDatabaseUrl("postgresql://dsh:dsh@127.0.0.1:55445/dsh_stage3_test"), {
      url: new URL("postgresql://dsh:dsh@127.0.0.1:55445/dsh_stage3_test"),
      host: "127.0.0.1", port: "55445", database: "dsh_stage3_test",
    });
    for (const value of [
      "postgresql://dsh:dsh@10.0.0.2:55445/dsh_stage3_test",
      "postgresql://dsh:dsh@127.0.0.1/dsh_stage3_test",
      "postgresql://dsh:dsh@127.0.0.1:55432/dsh_stage3_test",
      "postgresql://dsh:dsh@127.0.0.1:55445/dsh_admin_test",
      "postgresql://dsh:dsh@127.0.0.1:55445/dsh_stage3_test?host=10.0.0.2",
    ]) assert.throws(() => assertSafeStage3TestDatabaseUrl(value), value);
    delete process.env.STAGE3_TEST_ALLOW_RESET;
    assert.throws(() => assertSafeStage3TestDatabaseUrl("postgresql://dsh:dsh@127.0.0.1:55445/dsh_stage3_test"));
  } finally {
    if (previous === undefined) delete process.env.STAGE3_TEST_ALLOW_RESET;
    else process.env.STAGE3_TEST_ALLOW_RESET = previous;
  }
});
