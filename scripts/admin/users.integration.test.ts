import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { and, eq, inArray, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { runWithAdapter } from "@better-auth/core/context";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import {
  assertConnectedTestDatabase,
  assertSafeStage3TestDatabaseUrl,
  type SafeTestDatabase,
} from "./test-db-guard";
import type { AdminIdentity } from "../../src/server/admin/auth";

/**
 * Stage 3 isolated acceptance. It needs a dedicated EMPTY database whose name
 * is dsh_stage3_test and an explicit loopback port. It never runs against the
 * project database or the stage 1/2 test database.
 *
 *   STAGE3_TEST_ALLOW_RESET=1 \
 *   STAGE3_TEST_DATABASE_URL=postgresql://user:pass@127.0.0.1:55445/dsh_stage3_test \
 *   npm run admin:test
 */
const adminOrigin = "http://127.0.0.1:3228";
const communityOrigin = "http://127.0.0.1:3228";
const databaseUrl = process.env.STAGE3_TEST_DATABASE_URL?.trim();
let safe: SafeTestDatabase | null = null;
let guardError = "";
if (databaseUrl) {
  try {
    safe = assertSafeStage3TestDatabaseUrl(databaseUrl);
    process.env.DATABASE_URL = databaseUrl;
    process.env.ADMIN_AUTH_URL = adminOrigin;
    process.env.ADMIN_AUTH_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef";
    process.env.BETTER_AUTH_URL = communityOrigin;
    process.env.BETTER_AUTH_SECRET = "abcdef0123456789abcdef0123456789abcdef0123456789";
    process.env.ADMIN_LOGIN_COMBINATION_LIMIT = "5";
    process.env.ADMIN_LOGIN_USERNAME_LIMIT = "10";
    process.env.ADMIN_LOGIN_SOURCE_LIMIT = "30";
    process.env.ADMIN_LOGIN_WINDOW_SECONDS = "900";
    process.env.WECHAT_TRUSTED_IP_HEADER = "";
  } catch (error) {
    guardError = error instanceof Error ? error.message : "测试数据库守卫失败";
  }
}

const skip = !databaseUrl ? "需要 STAGE3_TEST_DATABASE_URL" : guardError ? `拒绝运行：${guardError}` : false;
const pluginId = "featherhunter-dsh-prompt";
const adminPassword = "correct-horse-admin-1";
const secondPassword = "correct-horse-admin-2";
const editorPassword = "correct-horse-editor-1";

async function applyMigration(client: Client, file: string) {
  const text = await readFile("drizzle/" + file, "utf8");
  for (const statement of text.split("--> statement-breakpoint").map(value => value.trim()).filter(Boolean)) {
    await client.query(statement);
  }
}

type Modules = Awaited<ReturnType<typeof load>>;
async function load() {
  const adminDb = await import("../../src/server/admin/db");
  const adminSchema = await import("../../src/server/admin/schema");
  const adminAuth = await import("../../src/server/admin/auth");
  const staff = await import("../../src/server/admin/staff");
  const staffAdmin = await import("../../src/server/admin/staff-admin");
  const site = await import("../../src/server/admin/site-users");
  const setup = await import("../../src/server/admin/setup");
  const communityDb = await import("../../src/server/community/db");
  const community = await import("../../src/server/community/auth");
  const cschema = await import("../../src/server/community/schema");
  const wechat = await import("../../src/server/community/wechat-store");
  const catalogSchema = await import("../../src/server/catalog/schema");
  const siteUsersRoute = await import("../../src/app/admin/api/site-users/route");
  const siteUserRoute = await import("../../src/app/admin/api/site-users/[id]/route");
  const siteActionsRoute = await import("../../src/app/admin/api/site-users/[id]/actions/route");
  const staffRoute = await import("../../src/app/admin/api/staff/route");
  const staffActionsRoute = await import("../../src/app/admin/api/staff/[id]/actions/route");
  const changePasswordRoute = await import("../../src/app/admin/api/auth/change-password/route");
  const setupPasswordRoute = await import("../../src/app/admin/api/auth/setup-password/route");
  const loginRoute = await import("../../src/app/admin/api/auth/login/route");
  return {
    ...adminDb, ...adminSchema, ...adminAuth, ...staff, ...staffAdmin, ...site, ...setup,
    ...communityDb, ...community, ...cschema, ...wechat, ...catalogSchema,
    communitySchema: cschema,
    routes: { siteUsersRoute, siteUserRoute, siteActionsRoute, staffRoute, staffActionsRoute, changePasswordRoute, setupPasswordRoute, loginRoute },
  };
}

let modules: Modules;
let admin1: AdminIdentity;
let admin2: AdminIdentity;
let editor: AdminIdentity;

function signedCookie(token: string, secret = process.env.BETTER_AUTH_SECRET!) {
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return "better-auth.session_token=" + encodeURIComponent(token + "." + signature);
}

function communityRequest(cookie: string) {
  return new Request(communityOrigin + "/api/account/session", { headers: { cookie } });
}

function adminErrorCode(error: unknown) {
  const value = error as { code?: string; body?: { code?: string } };
  return value?.code ?? value?.body?.code ?? "";
}

function signedAdminCookie(token: string) {
  const signature = createHmac("sha256", process.env.ADMIN_AUTH_SECRET!).update(token).digest("base64");
  return "dsh-admin.session_token=" + encodeURIComponent(token + "." + signature);
}

async function expectError(run: () => Promise<unknown>, code: string) {
  await assert.rejects(run, (error: unknown) => adminErrorCode(error) === code);
}

function requestBody(extra: Record<string, unknown> = {}) {
  return { source: "loopback", sourceKind: "loopback", ...extra };
}

test("stage 3 isolated account management acceptance", { skip }, async (t) => {
  modules = await load();
  const db = modules.adminDatabase();
  const cdb = modules.database();
  if (!safe) return;

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  await assertConnectedTestDatabase(client, safe);
  await client.query("DROP SCHEMA IF EXISTS public CASCADE");
  await client.query("DROP SCHEMA IF EXISTS admin_auth CASCADE");
  await client.query("DROP SCHEMA IF EXISTS drizzle CASCADE");
  await client.query("CREATE SCHEMA public");
  await migrate(cdb, { migrationsFolder: "drizzle" });
  // Re-running the stage 3 migration must be harmless.
  await applyMigration(client, "0006_account_management.sql");
  await client.end();
  modules.resetAdminAuthForTests();

  const first = await modules.initializeFirstAdmin({
    username: "admin1", displayName: "管理员一", password: adminPassword, role: "admin",
  });
  assert.equal(first.ok, true);
  assert.equal((await modules.createStaff({
    username: "admin2", displayName: "管理员二", password: secondPassword, role: "admin",
  })).ok, true);
  assert.equal((await modules.createStaff({
    username: "editor1", displayName: "编辑一", password: editorPassword, role: "editor",
  })).ok, true);

  async function identityFor(username: string): Promise<AdminIdentity> {
    const [row] = await db.select().from(modules.adminUser).where(eq(modules.adminUser.username, username));
    const [session] = await db.insert(modules.adminSession).values({
      userId: row.id,
      token: randomUUID(),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      lastSeenAt: new Date(),
    }).returning();
    return {
      id: row.id,
      username: row.username,
      name: row.name,
      role: row.role === "admin" ? "admin" : "editor",
      sessionId: session.id,
      sessionCreatedAt: session.createdAt,
      sessionExpiresAt: session.expiresAt,
      absoluteExpiresAt: new Date(session.createdAt.getTime() + 8 * 60 * 60 * 1000),
      idleExpiresAt: new Date(session.lastSeenAt.getTime() + 30 * 60 * 1000),
    };
  }

  admin1 = await identityFor("admin1");
  admin2 = await identityFor("admin2");
  editor = await identityFor("editor1");

  const wechatConfig = {
    appId: "wx1234567890abcdef",
    hashKey: Buffer.from("ab".repeat(32), "hex"),
  };
  const auth = modules.communityAuth();
  assert.ok(auth, "社区认证实例未配置");
  await modules.ensureCommunitySessionGuard();
  const context = await auth.$context;

  async function createCommunitySession(userId: string) {
    return context.internalAdapter.createSession(userId);
  }

  async function makeSiteUser(name: string, options: { github?: boolean; wechat?: boolean; status?: "active" | "suspended" } = {}) {
    const [row] = await cdb.insert(modules.user).values({
      name,
      email: randomUUID() + "@fixture.example",
      status: options.status ?? "active",
      suspendedAt: options.status === "suspended" ? new Date() : null,
    }).returning();
    if (options.github) {
      await cdb.insert(modules.account).values({
        accountId: "github-" + randomUUID(),
        providerId: "github",
        userId: row.id,
        accessToken: "oauth-access-token-" + randomUUID(),
      });
    }
    if (options.wechat) {
      await cdb.insert(modules.wechatIdentity).values({
        appId: wechatConfig.appId,
        openId: "openid-" + randomUUID(),
        userId: row.id,
      });
    }
    return row;
  }

  await t.test("migration adds the account lifecycle and the session insert guard", async () => {
    const [legacy] = await cdb.insert(modules.user).values({
      name: "旧用户", email: randomUUID() + "@fixture.example",
    }).returning();
    assert.equal(legacy.status, "active");
    assert.equal(legacy.suspendedAt, null);
    const triggers = await cdb.execute(sql`
      select tgname from pg_trigger where tgrelid = '"session"'::regclass and not tgisinternal
    `);
    assert.ok((triggers.rows as { tgname: string }[]).some(row => row.tgname === "session_user_active_guard"));
  });

  await t.test("console account creation is idempotent, never returns the token twice", async () => {
    const key = randomUUID();
    const body = requestBody({
      username: "created1", displayName: "新编辑", role: "editor", currentPassword: adminPassword,
    });
    const created = await modules.createStaffAccount(body, admin1, key);
    assert.equal(created.staff.username, "created1");
    assert.equal(created.staff.status, "pending_setup");
    assert.match(created.setupToken ?? "", /^[A-Za-z0-9_-]{43}$/);
    assert.equal(created.replayed, false);

    const replay = await modules.createStaffAccount(body, admin1, key);
    assert.equal(replay.replayed, true);
    assert.equal(replay.setupToken, null);
    assert.equal(replay.staff.id, created.staff.id);

    await expectError(() => modules.createStaffAccount({ ...body, role: "admin" }, admin1, key), "IDEMPOTENCY_CONFLICT");

    const [ledger] = await db.select().from(modules.adminIdempotency).where(eq(modules.adminIdempotency.action, "staff.create"));
    assert.ok(ledger);
    assert.equal(JSON.stringify(ledger.result).includes(created.setupToken!), false);
    assert.equal(JSON.stringify(ledger.result).includes("password"), false);
  });

  await t.test("creation and reset require a recent password and audit refusals", async () => {
    await expectError(() => modules.createStaffAccount(
      requestBody({ username: "nope1", displayName: "不创建", role: "editor", currentPassword: "wrong-password" }),
      admin1, randomUUID(),
    ), "REAUTH_FAILED");
    const rows = await db.select().from(modules.adminAuditLog).where(eq(modules.adminAuditLog.action, "auth.reauth.failure"));
    assert.ok(rows.length > 0);
    assert.equal(JSON.stringify(rows).includes("wrong-password"), false);
  });

  let pendingOne: { id: string; token: string };
  await t.test("one-time setup credentials activate the account exactly once", async () => {
    const body = requestBody({
      username: "setup1", displayName: "设置一", role: "editor", currentPassword: adminPassword,
    });
    const created = await modules.createStaffAccount(body, admin1, randomUUID());
    assert.ok(created.setupToken);
    pendingOne = { id: created.staff.id, token: created.setupToken! };

    const consumed = await modules.consumeSetupToken({ token: pendingOne.token, password: "setup-password-1" });
    assert.equal(consumed.ok, true);
    const [row] = await db.select().from(modules.adminUser).where(eq(modules.adminUser.id, pendingOne.id));
    assert.equal(row.status, "active");
    const [credential] = await db.select().from(modules.adminAccount).where(eq(modules.adminAccount.userId, pendingOne.id));
    assert.ok(credential.password);
    await expectError(() => modules.consumeSetupToken({ token: pendingOne.token, password: "setup-password-2" }), "SETUP_TOKEN_INVALID");

    const audit = await db.select().from(modules.adminAuditLog).where(eq(modules.adminAuditLog.action, "staff.password.setup"));
    assert.ok(audit.length > 0);
    assert.equal(JSON.stringify(audit).includes(pendingOne.token), false);
    assert.equal(JSON.stringify(audit).includes("setup-password-1"), false);
  });

  await t.test("expired credentials fail and a new issue revokes the old one", async () => {
    const expired = await modules.createStaffAccount(requestBody({
      username: "expired1", displayName: "过期", role: "editor", currentPassword: adminPassword,
    }), admin1, randomUUID());
    assert.ok(expired.setupToken);
    await db.update(modules.adminPasswordSetup).set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(modules.adminPasswordSetup.userId, expired.staff.id));
    await expectError(() => modules.consumeSetupToken({ token: expired.setupToken!, password: "expired-password-1" }), "SETUP_TOKEN_INVALID");

    const target = await modules.createStaffAccount(requestBody({
      username: "rotate1", displayName: "轮换", role: "editor", currentPassword: adminPassword,
    }), admin1, randomUUID());
    assert.ok(target.setupToken);
    const firstReset = await modules.resetStaffPassword(target.staff.id, requestBody({
      currentPassword: adminPassword, reason: "第一次重置",
    }), admin1, randomUUID());
    assert.ok(firstReset.setupToken);
    const secondReset = await modules.resetStaffPassword(target.staff.id, requestBody({
      currentPassword: adminPassword, reason: "第二次重置",
    }), admin1, randomUUID());
    assert.ok(secondReset.setupToken);
    await expectError(() => modules.consumeSetupToken({ token: firstReset.setupToken!, password: "rotated-password-1" }), "SETUP_TOKEN_INVALID");
    await modules.consumeSetupToken({ token: secondReset.setupToken!, password: "rotated-password-2" });
  });

  await t.test("reset removes the old credential and keeps the reset purpose", async () => {
    const created = await modules.createStaff({
      username: "resetlegacy", displayName: "旧密账号", password: "legacy-password-1", role: "editor",
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const reset = await modules.resetStaffPassword(created.id, requestBody({
      currentPassword: adminPassword, reason: "重置旧账号",
    }), admin1, randomUUID());
    assert.ok(reset.setupToken);
    assert.equal((await db.select().from(modules.adminAccount)
      .where(eq(modules.adminAccount.userId, created.id))).length, 0);

    const openToken = async () => {
      const [row] = await db.select().from(modules.adminPasswordSetup).where(and(
        eq(modules.adminPasswordSetup.userId, created.id),
        sql`${modules.adminPasswordSetup.consumedAt} is null`,
        sql`${modules.adminPasswordSetup.revokedAt} is null`,
      ));
      return row;
    };
    assert.equal((await openToken()).purpose, "reset");

    // Disable revokes the open credential and enable must not resurrect the
    // deleted password.
    await modules.setStaffStatus(created.id, requestBody({ status: "disabled", reason: "停用旧密账号" }), admin1, randomUUID());
    await expectError(() => modules.consumeSetupToken({
      token: reset.setupToken!, password: "new-legacy-password-1",
    }), "SETUP_TOKEN_INVALID");
    const enabled = await modules.setStaffStatus(created.id, requestBody({ status: "active" }), admin1, randomUUID());
    assert.equal(enabled.staff.status, "pending_setup");
    assert.equal((await db.select().from(modules.adminAccount)
      .where(eq(modules.adminAccount.userId, created.id))).length, 0);

    const afterEnable = await modules.resetStaffPassword(created.id, requestBody({
      currentPassword: adminPassword, reason: "恢复后重新签发",
    }), admin1, randomUUID());
    assert.ok(afterEnable.setupToken);
    assert.equal((await openToken()).purpose, "reset");
    await modules.consumeSetupToken({ token: afterEnable.setupToken!, password: "new-legacy-password-1" });
    const [credential] = await db.select().from(modules.adminAccount)
      .where(eq(modules.adminAccount.userId, created.id));
    assert.ok(credential.password);
    assert.equal(await verifyPassword({ hash: credential.password!, password: "new-legacy-password-1" }), true);
    assert.equal(await verifyPassword({ hash: credential.password!, password: "legacy-password-1" }), false);

    const again = await modules.resetStaffPassword(created.id, requestBody({ currentPassword: adminPassword }), admin1, randomUUID());
    assert.ok(again.setupToken);
    assert.equal((await openToken()).purpose, "reset");
  });

  await t.test("setup consumption and reset share the guard order without deadlocking", async () => {
    const created = await modules.createStaffAccount(requestBody({
      username: "raceconsume", displayName: "并发凭证", role: "editor", currentPassword: adminPassword,
    }), admin1, randomUUID());
    assert.ok(created.setupToken);
    const results = await Promise.allSettled([
      modules.consumeSetupToken({ token: created.setupToken!, password: "race-password-1" }),
      modules.resetStaffPassword(created.staff.id, requestBody({
        currentPassword: adminPassword, reason: "并发重置",
      }), admin1, randomUUID()),
    ]);
    assert.ok(results.every(result => result.status === "fulfilled" || adminErrorCode(result.reason) === "SETUP_TOKEN_INVALID"));
    const [row] = await db.select().from(modules.adminUser).where(eq(modules.adminUser.id, created.staff.id));
    assert.equal(row.status, "pending_setup");
  });

  await t.test("disabled accounts cannot revive a stale setup credential", async () => {
    const created = await modules.createStaffAccount(requestBody({
      username: "stale1", displayName: "陈旧", role: "editor", currentPassword: adminPassword,
    }), admin1, randomUUID());
    assert.ok(created.setupToken);
    await modules.resetStaffPassword(created.staff.id, requestBody({ currentPassword: adminPassword }), admin1, randomUUID());
    // Disable revokes the open credential; the old token must not reactivate it.
    await modules.setStaffStatus(created.staff.id, requestBody({ status: "disabled", reason: "停用测试" }), admin1, randomUUID());
    await expectError(() => modules.consumeSetupToken({ token: created.setupToken!, password: "stale-password-1" }), "SETUP_TOKEN_INVALID");
    const [row] = await db.select().from(modules.adminUser).where(eq(modules.adminUser.id, created.staff.id));
    assert.equal(row.status, "disabled");
  });

  await t.test("the last active administrator is protected from disable, demotion and reset", async () => {
    // Temporarily make admin2 the only enabled administrator.
    await db.update(modules.adminUser).set({ status: "disabled" }).where(eq(modules.adminUser.id, admin1.id));
    const fresh = await identityFor("admin2");
    await expectError(() => modules.setStaffStatus(fresh.id, requestBody({ status: "disabled", reason: "最后一个" }), fresh, randomUUID()), "LAST_ADMIN");
    await expectError(() => modules.changeStaffRole(fresh.id, requestBody({ role: "editor", reason: "最后一个" }), fresh, randomUUID()), "LAST_ADMIN");
    await expectError(() => modules.resetStaffPassword(fresh.id, requestBody({ currentPassword: secondPassword, reason: "最后一个" }), fresh, randomUUID()), "LAST_ADMIN");
    await db.update(modules.adminUser).set({ status: "active" }).where(eq(modules.adminUser.id, admin1.id));
  });

  await t.test("two administrators cannot disable or demote each other concurrently", async () => {
    const a = await identityFor("admin1");
    const b = await identityFor("admin2");
    const outcomes = await Promise.allSettled([
      modules.changeStaffRole(b.id, requestBody({ role: "editor", reason: "并发一" }), a, randomUUID()),
      modules.changeStaffRole(a.id, requestBody({ role: "editor", reason: "并发二" }), b, randomUUID()),
    ]);
    assert.equal(outcomes.filter(item => item.status === "fulfilled").length, 1);
    const active = await db.select().from(modules.adminUser)
      .where(sql`${modules.adminUser.role} = 'admin' and ${modules.adminUser.status} = 'active'`);
    assert.ok(active.length >= 1);
    await db.update(modules.adminUser).set({ role: "admin" }).where(inArray(modules.adminUser.id, [a.id, b.id]));
    // Re-establish both identities: whichever administrator lost the race had
    // every session revoked by the winning demotion.
    admin1 = await identityFor("admin1");
    admin2 = await identityFor("admin2");
  });

  await t.test("a demotion or disable revokes sessions, and stale identities cannot act", async () => {
    const target = await identityFor("admin2");
    await modules.setStaffStatus(target.id, requestBody({ status: "disabled", reason: "停用并发测试" }), admin1, randomUUID());
    const sessions = await db.select().from(modules.adminSession).where(eq(modules.adminSession.userId, target.id));
    assert.equal(sessions.length, 0);
    await expectError(() => modules.changeStaffRole(editor.id, requestBody({ role: "admin", reason: "越权" }), target, randomUUID()), "AUTH_REQUIRED");
    // Restore admin2 as an active administrator.
    await modules.setStaffStatus(target.id, requestBody({ status: "active", reason: "恢复测试" }), admin1, randomUUID());
    const [row] = await db.select().from(modules.adminUser).where(eq(modules.adminUser.id, target.id));
    assert.equal(row.status, "active");
  });

  await t.test("role promotion revokes sessions and dedicated revocation is audited", async () => {
    const target = await identityFor("editor1");
    const promoted = await modules.changeStaffRole(target.id, requestBody({
      role: "admin", reason: "提升测试",
    }), admin1, randomUUID());
    assert.equal(promoted.staff.role, "admin");
    assert.equal((await db.select().from(modules.adminSession)
      .where(eq(modules.adminSession.userId, target.id))).length, 0);
    await modules.changeStaffRole(target.id, requestBody({ role: "editor", reason: "降回测试" }), admin1, randomUUID());

    const withSessions = await identityFor("editor1");
    const revoked = await modules.revokeStaffSessions(withSessions.id, requestBody({
      reason: "单独撤销会话",
    }), admin1, randomUUID());
    assert.ok(revoked.sessionsRevoked >= 1);
    assert.equal(revoked.staff.status, "active");
    assert.equal((await db.select().from(modules.adminSession)
      .where(eq(modules.adminSession.userId, target.id))).length, 0);
    const audit = await db.select().from(modules.adminAuditLog)
      .where(eq(modules.adminAuditLog.action, "staff.sessions.revoke"));
    assert.ok(audit.some(row => row.detail.sessionsRevoked === revoked.sessionsRevoked));
  });

  await t.test("enabling an account without a credential returns it to pending setup", async () => {
    const created = await modules.createStaffAccount(requestBody({
      username: "noauth1", displayName: "无密码", role: "editor", currentPassword: adminPassword,
    }), admin1, randomUUID());
    await modules.setStaffStatus(created.staff.id, requestBody({ status: "disabled", reason: "先停用" }), admin1, randomUUID());
    const enabled = await modules.setStaffStatus(created.staff.id, requestBody({ status: "active" }), admin1, randomUUID());
    assert.equal(enabled.staff.status, "pending_setup");
  });

  await t.test("self password change revokes every console session and rotates the hash", async () => {
    const self = await identityFor("editor1");
    const before = await db.select().from(modules.adminSession).where(eq(modules.adminSession.userId, self.id));
    assert.ok(before.length > 0);
    const result = await modules.changeOwnPassword(requestBody({
      currentPassword: editorPassword, newPassword: "editor-password-new-1",
    }), self);
    assert.equal(result.ok, true);
    assert.equal(result.sessionsRevoked, before.length);
    assert.equal((await db.select().from(modules.adminSession).where(eq(modules.adminSession.userId, self.id))).length, 0);
    await expectError(() => modules.changeOwnPassword(requestBody({
      currentPassword: "editor-password-new-1", newPassword: "editor-password-new-2",
    }), self), "AUTH_REQUIRED");
  });

  await t.test("login rejects a session whose credential changed before the final lock", async () => {
    const created = await modules.createStaff({
      username: "raceauth", displayName: "登录竞态", password: "race-password-old-1", role: "admin",
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const loginRequest = (password: string) => new Request(adminOrigin + "/admin/api/auth/login", {
      method: "POST",
      headers: { host: "127.0.0.1:3228", origin: adminOrigin, "content-type": "application/json" },
      body: JSON.stringify({ username: "raceauth", password }),
    });

    const blocker = new Client({ connectionString: databaseUrl });
    await blocker.connect();
    let committed = false;
    try {
      await blocker.query("begin");
      // FOR NO KEY UPDATE still allows the session INSERT's FK KEY SHARE lock,
      // while the login route's final FOR UPDATE on the account blocks.
      await blocker.query('select id from admin_auth."user" where id = $1 for no key update', [created.id]);
      const pending = modules.routes.loginRoute.POST(loginRequest("race-password-old-1"));
      // Wait until Better Auth has verified the old hash and inserted its
      // session; the final boundary is then blocked on the account row held by
      // the blocker transaction.
      let signedIn = false;
      for (let attempt = 0; attempt < 150 && !signedIn; attempt++) {
        const rows = await db.select({ id: modules.adminSession.id }).from(modules.adminSession)
          .where(eq(modules.adminSession.userId, created.id));
        signedIn = rows.length > 0;
        if (!signedIn) await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.equal(signedIn, true);
      await blocker.query(
        "update admin_auth.account set password = $2 where user_id = $1 and provider_id = 'credential'",
        [created.id, await hashPassword("race-password-new-1")],
      );
      await blocker.query("commit");
      committed = true;

      const response = await pending;
      assert.equal(response.status, 401);
      assert.equal((await db.select().from(modules.adminSession)
        .where(eq(modules.adminSession.userId, created.id))).length, 0);
      const audit = await db.select().from(modules.adminAuditLog)
        .where(eq(modules.adminAuditLog.action, "auth.login.failure"));
      assert.ok(audit.some(row => row.targetId === created.id && row.reason === "CREDENTIAL_CHANGED"));

      const retried = await modules.routes.loginRoute.POST(loginRequest("race-password-new-1"));
      assert.equal(retried.status, 200);
      await db.delete(modules.adminSession).where(eq(modules.adminSession.userId, created.id));
    } finally {
      if (!committed) await blocker.query("rollback").catch(() => undefined);
      await blocker.end().catch(() => undefined);
    }
  });

  const site = await (async () => {
    const person = await makeSiteUser("站点甲", { github: true, wechat: true });
    await cdb.insert(modules.favorites).values({ userId: person.id, pluginId });
    await cdb.insert(modules.ratings).values({ userId: person.id, pluginId, value: 5, used: true });
    await cdb.insert(modules.comments).values({
      pluginId, userId: person.id, body: "站点甲的评论", status: "visible",
      submissionKey: randomUUID(), submissionHash: "fixture",
    });
    return person;
  })();

  await t.test("site user listings expose no email, external identity, token or session data", async () => {
    const list = await modules.listSiteUsers({ q: "站点甲", limit: 25 });
    assert.ok(list.items.some(item => item.id === site.id));
    const detail = await modules.siteUserDetail(site.id);
    assert.ok(detail);
    assert.deepEqual(detail.counts, { favorites: 1, ratings: 1, comments: 1 });
    assert.deepEqual(detail.loginMethods, { github: true, wechat: true });
    const serialized = JSON.stringify({ list, detail });
    assert.equal(serialized.includes(site.email), false);
    assert.equal(serialized.includes("oauth-access-token"), false);
    assert.equal(serialized.includes("openid-"), false);
    const staffList = await modules.listStaff({ q: "editor1" });
    assert.equal(JSON.stringify(staffList).includes("password"), false);
    assert.equal(JSON.stringify(staffList).includes("@admin.invalid"), false);
    const adminDetail = await modules.staffDetail(admin1.id);
    assert.ok(adminDetail);
    assert.equal(adminDetail.hasPassword, true);
    assert.ok(adminDetail.sessionCount >= 1);
  });

  await t.test("site pagination keeps rows that share a millisecond", async () => {
    const name = "微秒" + randomUUID().slice(0, 8);
    const [early] = await cdb.insert(modules.user).values({
      name, email: randomUUID() + "@fixture.example",
    }).returning();
    const [late] = await cdb.insert(modules.user).values({
      name, email: randomUUID() + "@fixture.example",
    }).returning();
    await cdb.execute(sql`update "user" set created_at = timestamp '2026-01-01 00:00:00.000100' where id = ${early.id}`);
    await cdb.execute(sql`update "user" set created_at = timestamp '2026-01-01 00:00:00.000900' where id = ${late.id}`);
    const first = await modules.listSiteUsers({ q: name, limit: 1 });
    assert.equal(first.items.length, 1);
    assert.ok(first.nextCursor);
    const cursor = modules.decodeSiteUserCursor(first.nextCursor);
    assert.ok(cursor);
    const second = await modules.listSiteUsers({ q: name, limit: 1, cursor });
    assert.equal(second.items.length, 1);
    assert.equal(new Set([first.items[0].id, second.items[0].id]).size, 2);
  });

  await t.test("suspension deletes sessions, keeps content and blocks both login paths", async () => {
    const session = await createCommunitySession(site.id);
    assert.ok(session);
    assert.equal((await modules.readSession(communityRequest(signedCookie(session.token))))?.user.id, site.id);

    const action = await modules.actOnSiteUser(site.id, {
      action: "suspend", reason: "验收停用",
    }, admin1, randomUUID());
    assert.equal(action.changed, true);
    assert.ok(action.sessionsRevoked >= 1);
    assert.equal(await modules.readSession(communityRequest(signedCookie(session.token))), null);

    const [row] = await cdb.select().from(modules.user).where(eq(modules.user.id, site.id));
    assert.equal(row.status, "suspended");
    assert.ok(row.suspendedAt);
    // additionalFields makes the status visible through findUserById, which is
    // the value the Better Auth session hook reads on a real OAuth callback.
    const found = await context.internalAdapter.findUserById(site.id);
    assert.equal((found as { status?: string } | null)?.status, "suspended");

    // Better Auth's session hook refuses the suspended account.
    await assert.rejects(() => createCommunitySession(site.id), (error: unknown) =>
      (error as { body?: { code?: string } }).body?.code === "ACCOUNT_SUSPENDED");
    // The database trigger refuses a direct insert even if a future code path
    // bypasses the hook.
    await assert.rejects(() => cdb.insert(modules.session).values({
      userId: site.id, token: randomUUID(), expiresAt: new Date(Date.now() + 60_000),
    }), (error: unknown) => {
      const value = error as { code?: string; cause?: { code?: string }; message?: string };
      return value.code === "P0001" || value.cause?.code === "P0001" || /community_account_suspended/.test(value.message ?? "");
    });

    const [beforeResume] = await cdb.select().from(modules.user).where(eq(modules.user.id, site.id));
    assert.equal(beforeResume.name, "站点甲");
    assert.deepEqual((await modules.siteUserDetail(site.id))?.counts, { favorites: 1, ratings: 1, comments: 1 });

    await modules.actOnSiteUser(site.id, { action: "resume", reason: "验收恢复" }, admin1, randomUUID());
    const restored = await createCommunitySession(site.id);
    assert.ok(restored);
    assert.equal((await modules.readSession(communityRequest(signedCookie(restored.token))))?.user.id, site.id);
    assert.deepEqual((await modules.siteUserDetail(site.id))?.counts, { favorites: 1, ratings: 1, comments: 1 });

    const audits = await db.select().from(modules.adminAuditLog)
      .where(inArray(modules.adminAuditLog.action, ["site_user.suspend", "site_user.resume"]));
    assert.ok(audits.some(item => item.detail.fromStatus === "active" && item.detail.toStatus === "suspended"));
    assert.ok(audits.some(item => item.detail.fromStatus === "suspended" && item.detail.toStatus === "active"));
    assert.equal(JSON.stringify(audits).includes(site.email), false);
  });

  await t.test("session issuance and suspension cannot leave a live session behind", async () => {
    const person = await makeSiteUser("并发用户", { github: true });
    await Promise.allSettled([
      createCommunitySession(person.id),
      modules.actOnSiteUser(person.id, { action: "suspend", reason: "并发停用" }, admin1, randomUUID()),
    ]);
    const [row] = await cdb.select().from(modules.user).where(eq(modules.user.id, person.id));
    assert.equal(row.status, "suspended");
    const sessions = await cdb.select().from(modules.session).where(eq(modules.session.userId, person.id));
    assert.equal(sessions.length, 0);
  });

  await t.test("the wrapped session creator maps the trigger race to ACCOUNT_SUSPENDED", async () => {
    const person = await makeSiteUser("触发器竞态", { github: true });
    const blocker = new Client({ connectionString: databaseUrl });
    await blocker.connect();
    try {
      await blocker.query("begin");
      await blocker.query('select id from "user" where id = $1 for update', [person.id]);
      // The hook observes `active`, then the INSERT blocks on the same user row.
      const pending = createCommunitySession(person.id);
      await new Promise(resolve => setTimeout(resolve, 150));
      await blocker.query('update "user" set status = $$suspended$$, suspended_at = now() where id = $1', [person.id]);
      await blocker.query('delete from "session" where user_id = $1', [person.id]);
      await blocker.query("commit");
      await expectError(() => pending, "ACCOUNT_SUSPENDED");
      assert.equal((await cdb.select().from(modules.session)
        .where(eq(modules.session.userId, person.id))).length, 0);
    } finally {
      await blocker.end().catch(() => undefined);
    }
  });

  await t.test("synthetic WeChat completion checks account status before issuing a session", async () => {
    const active = await makeSiteUser("微信活动", { wechat: true });
    const identity = await createCommunitySession(active.id);
    assert.ok(identity);

    async function confirmedChallenge(openId: string, purpose: "login" | "link", owner?: { id: string; userId: string; createdAt: Date }) {
      const proof = { key: "browser-" + randomUUID(), secret: randomBytes(32).toString("base64url") };
      await cdb.insert(modules.wechatBrowser).values({ key: proof.key, generation: 1 });
      const [record] = await cdb.insert(modules.wechatChallenge).values({
        purpose,
        appId: wechatConfig.appId,
        browserKey: proof.key,
        generation: 1,
        secretHash: modules.digest(wechatConfig, "proof", proof.secret),
        expiresAt: new Date(Date.now() + 5 * 60_000),
        destination: purpose === "link" ? "/account?tab=profile" : "/",
        ownerId: owner?.userId ?? null,
        sessionId: owner?.id ?? null,
        openId,
        status: "confirmed",
      }).returning();
      return { proof, record };
    }

    async function complete(config: typeof wechatConfig, proof: { key: string; secret: string }, id: string,
      current: { id: string; userId: string; createdAt: Date } | null, confirmation?: string) {
      return modules.completeChallenge(config, proof, id, current, confirmation, async (tx, member) => {
        const adapter = drizzleAdapter(tx, { provider: "pg", schema: modules.communitySchema })(context.options);
        const session = await runWithAdapter(adapter, () => context.internalAdapter.createSession(member.id));
        return { session, user: member };
      });
    }

    const [binding] = await cdb.select().from(modules.wechatIdentity).where(eq(modules.wechatIdentity.userId, active.id));
    const ok = await confirmedChallenge(binding.openId, "login");
    const completed = await complete(wechatConfig, ok.proof, ok.record.id, null);
    assert.ok(completed.authenticated);
    const issued = await cdb.select().from(modules.session).where(eq(modules.session.userId, active.id));
    assert.ok(issued.length >= 1);

    await modules.actOnSiteUser(active.id, { action: "suspend", reason: "微信停用" }, admin1, randomUUID());
    const denied = await confirmedChallenge(binding.openId, "login");
    await expectError(() => complete(wechatConfig, denied.proof, denied.record.id, null), "ACCOUNT_SUSPENDED");

    const link = await confirmedChallenge(binding.openId, "link", {
      id: identity.id, userId: active.id, createdAt: identity.createdAt,
    });
    await expectError(() => complete(wechatConfig, link.proof, link.record.id, {
      id: identity.id, userId: active.id, createdAt: identity.createdAt,
    }, "ABCDEFGH"), "ACCOUNT_SUSPENDED");
  });

  await t.test("HTTP routes enforce admin role, fixed origin, idempotency and no-store", async () => {
    const webAdmin = await identityFor("admin1");
    const webEditor = await identityFor("editor1");
    const [adminSessionRow] = await db.select().from(modules.adminSession)
      .where(eq(modules.adminSession.id, webAdmin.sessionId));
    const [editorSessionRow] = await db.select().from(modules.adminSession)
      .where(eq(modules.adminSession.id, webEditor.sessionId));
    const adminCookie = signedAdminCookie(adminSessionRow.token);
    const editorCookie = signedAdminCookie(editorSessionRow.token);

    function routeRequest(path: string, options: {
      method?: string; cookie?: string; origin?: string; body?: unknown; host?: string; type?: string;
    } = {}) {
      const headers = new Headers({
        host: options.host ?? "127.0.0.1:3228",
        origin: options.origin ?? adminOrigin,
      });
      if (options.cookie) headers.set("cookie", options.cookie);
      if ((options.method ?? "GET") !== "GET") {
        headers.set("content-type", options.type ?? "application/json");
        headers.set("sec-fetch-site", "same-origin");
      }
      return new Request(adminOrigin + path, {
        method: options.method ?? "GET",
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      });
    }

    const list = await modules.routes.siteUsersRoute.GET(routeRequest("/admin/api/site-users?limit=10", { cookie: adminCookie }));
    assert.equal(list.status, 200);
    assert.match(list.headers.get("cache-control") ?? "", /no-store/);
    assert.match(list.headers.get("x-robots-tag") ?? "", /noindex/);
    const listBody = await list.text();
    assert.equal(listBody.includes("@fixture.example"), false);
    assert.equal(listBody.includes("oauth-access-token"), false);

    assert.equal((await modules.routes.siteUsersRoute.GET(
      routeRequest("/admin/api/site-users", { cookie: editorCookie }))).status, 403);
    assert.equal((await modules.routes.siteUsersRoute.GET(
      routeRequest("/admin/api/site-users?cursor=junk", { cookie: adminCookie }))).status, 422);
    assert.equal((await modules.routes.siteUserRoute.GET(
      routeRequest("/admin/api/site-users/" + site.id, { cookie: adminCookie }),
      { params: Promise.resolve({ id: site.id }) })).status, 200);
    assert.equal((await modules.routes.siteUserRoute.GET(
      routeRequest("/admin/api/site-users/" + site.id, { cookie: editorCookie }),
      { params: Promise.resolve({ id: site.id }) })).status, 403);

    const missingReason = await modules.routes.siteActionsRoute.POST(
      routeRequest("/admin/api/site-users/" + site.id + "/actions", {
        method: "POST", cookie: adminCookie, body: { action: "revoke-sessions" },
      }),
      { params: Promise.resolve({ id: site.id }) },
    );
    assert.equal(missingReason.status, 422);
    assert.equal((await missingReason.json() as { error: string }).error, "REASON_REQUIRED");

    const editorWrite = await modules.routes.siteActionsRoute.POST(
      routeRequest("/admin/api/site-users/" + site.id + "/actions", {
        method: "POST", cookie: editorCookie, body: { action: "revoke-sessions", reason: "越权" },
      }),
      { params: Promise.resolve({ id: site.id }) },
    );
    assert.equal(editorWrite.status, 403);

    const missingKey = await modules.routes.staffRoute.POST(routeRequest("/admin/api/staff", {
      method: "POST", cookie: adminCookie,
      body: { username: "http1", displayName: "HTTP", role: "editor", currentPassword: adminPassword },
    }));
    assert.equal(missingKey.status, 400);
    assert.equal((await missingKey.json() as { error: string }).error, "INVALID_IDEMPOTENCY_KEY");

    const crossOrigin = await modules.routes.changePasswordRoute.POST(routeRequest("/admin/api/auth/change-password", {
      method: "POST", cookie: adminCookie, origin: "http://evil.example",
      body: { currentPassword: adminPassword, newPassword: "unused-password-1" },
    }));
    assert.equal(crossOrigin.status, 403);
    assert.equal((await crossOrigin.json() as { error: string }).error, "CROSS_ORIGIN");

    const setupQuery = await modules.routes.setupPasswordRoute.POST(routeRequest(
      "/admin/api/auth/setup-password?token=leaked", {
        method: "POST", body: { token: "a".repeat(43), password: "unused-password-1" },
      }));
    assert.equal(setupQuery.status, 400);
    assert.equal((await setupQuery.json() as { error: string }).error, "INVALID_INPUT");
  });

  await t.test("local rescue restores the last administrator and audits without a password", async () => {
    // Force the fixture into the "no enabled administrator" state that only a
    // local operator can repair.
    await db.update(modules.adminUser).set({ status: "disabled" }).where(eq(modules.adminUser.role, "admin"));
    const result = await modules.rescueStaffPassword({
      username: "editor1", password: "rescue-password-1", actorName: "fixture-cli", reason: "本机救援验收",
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.role, "admin");
      assert.equal(result.promoted, true);
    }
    const [row] = await db.select().from(modules.adminUser).where(eq(modules.adminUser.username, "editor1"));
    assert.equal(row.status, "active");
    assert.equal(row.role, "admin");
    assert.equal((await db.select().from(modules.adminSession).where(eq(modules.adminSession.userId, row.id))).length, 0);
    const audit = await db.select().from(modules.adminAuditLog).where(eq(modules.adminAuditLog.action, "staff.rescue"));
    assert.ok(audit.length > 0);
    const text = JSON.stringify(audit);
    assert.equal(text.includes("rescue-password-1"), false);
    await db.update(modules.adminUser).set({ role: "editor" }).where(eq(modules.adminUser.id, row.id));
    await db.update(modules.adminUser).set({ status: "active" }).where(eq(modules.adminUser.id, admin1.id));
  });

  await t.test("the audit trail never contains passwords, setup tokens or OAuth tokens", async () => {
    const rows = await db.select().from(modules.adminAuditLog);
    const text = JSON.stringify(rows);
    for (const secret of [adminPassword, secondPassword, editorPassword, "rescue-password-1", "setup-password-1", "oauth-access-token"]) {
      assert.equal(text.includes(secret), false, secret);
    }
    assert.equal(text.includes("@fixture.example"), false);
  });

  await t.test("a stale admin identity cannot finish after a role change", async () => {
    const stale = await identityFor("admin1");
    await db.update(modules.adminUser).set({ role: "editor" }).where(eq(modules.adminUser.id, stale.id));
    await expectError(() => modules.changeStaffRole(admin2.id, requestBody({ role: "admin", reason: "陈旧会话" }), stale, randomUUID()), "AUTH_REQUIRED");
    await expectError(() => modules.actOnSiteUser(site.id, {
      action: "revoke-sessions", reason: "陈旧站点操作",
    }, stale, randomUUID()), "AUTH_REQUIRED");
    await db.update(modules.adminUser).set({ role: "admin" }).where(eq(modules.adminUser.id, stale.id));
  });
});

after(async () => {
  if (!modules) return;
  await modules.closeAdminDatabase().catch(() => undefined);
  await modules.closeDatabase().catch(() => undefined);
});
