import assert from "node:assert/strict";
import test, { after } from "node:test";
import { readFile } from "node:fs/promises";
import { eq, sql } from "drizzle-orm";
import { Client } from "pg";
import { assertConnectedTestDatabase, assertSafeTestDatabaseUrl, type SafeTestDatabase } from "./test-db-guard";

/**
 * Integration acceptance for the isolated database. It requires an EMPTY
 * PostgreSQL database and never runs against the project's primary database.
 *
 *   ADMIN_TEST_DATABASE_URL=postgresql://user:pass@127.0.0.1:55433/dsh_admin_test \
 *   ADMIN_TEST_ALLOW_RESET=1 npm run admin:test
 *
 * The reset flag is mandatory because the suite drops and recreates the
 * public, admin_auth and drizzle schemas.
 */
const origin = "http://127.0.0.1:3221";
const url = process.env.ADMIN_TEST_DATABASE_URL?.trim();
let safe: SafeTestDatabase | null = null;
let guardError = "";
if (url) {
  try {
    safe = assertSafeTestDatabaseUrl(url);
    process.env.DATABASE_URL = url;
    process.env.ADMIN_AUTH_URL = origin;
    process.env.ADMIN_AUTH_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef";
    process.env.ADMIN_LOGIN_COMBINATION_LIMIT = "5";
    process.env.ADMIN_LOGIN_USERNAME_LIMIT = "10";
    process.env.ADMIN_LOGIN_SOURCE_LIMIT = "30";
    process.env.ADMIN_LOGIN_WINDOW_SECONDS = "900";
  } catch (error) {
    guardError = error instanceof Error ? error.message : "测试数据库守卫失败";
  }
}

const skip = !url ? "需要 ADMIN_TEST_DATABASE_URL" : guardError ? `拒绝运行：${guardError}` : false;

async function applyAdminMigration(client: Client) {
  const sqlText = await readFile("drizzle/0004_admin_console.sql", "utf8");
  for (const statement of sqlText.split("--> statement-breakpoint").map(value => value.trim()).filter(Boolean)) {
    await client.query(statement);
  }
}

type Modules = Awaited<ReturnType<typeof load>>;
async function load() {
  const db = await import("../../src/server/admin/db");
  const staff = await import("../../src/server/admin/staff");
  const auth = await import("../../src/server/admin/auth");
  const schema = await import("../../src/server/admin/schema");
  const config = await import("../../src/server/admin/config");
  const login = await import("../../src/app/admin/api/auth/login/route");
  const logout = await import("../../src/app/admin/api/auth/logout/route");
  const session = await import("../../src/app/admin/api/session/route");
  const audit = await import("../../src/app/admin/api/audit/route");
  const overview = await import("../../src/app/admin/api/overview/route");
  const auditLib = await import("../../src/server/admin/audit");
  return { ...db, ...staff, ...auth, ...schema, ...config, ...auditLib, login, logout, session, audit, overview };
}

let modules: Modules;
let adminCookie = "";
let editorCookie = "";

function loginRequest(username: string, password: string, headers: Record<string, string> = {}) {
  return new Request(origin + "/admin/api/auth/login", {
    method: "POST",
    headers: { origin, host: "127.0.0.1:3221", "content-type": "application/json", ...headers },
    body: JSON.stringify({ username, password }),
  });
}

function cookieOf(response: Response) {
  const value = response.headers.getSetCookie().find(cookie => cookie.startsWith("dsh-admin.session_token="));
  assert.ok(value, "缺少后台会话 Cookie");
  return value.split(";")[0];
}

function withCookie(cookie: string, path: string, headers: Record<string, string> = {}) {
  return new Request(origin + path, {
    headers: { origin, host: "127.0.0.1:3221", cookie, ...headers },
  });
}

async function login(username: string, password: string) {
  const response = await modules.login.POST(loginRequest(username, password));
  assert.equal(response.status, 200);
  const body = await response.clone().json() as { user?: { username?: string } };
  assert.equal(body.user?.username, username);
  return { response, cookie: cookieOf(response) };
}

test("isolated admin integration acceptance", { skip }, async (t) => {
  modules = await load();
  const db = modules.adminDatabase();
  if (!safe) return;
  const client = new Client({ connectionString: url });
  await client.connect();
  await assertConnectedTestDatabase(client, safe);
  // Only reset objects owned by this feature. Community tables and the public
  // schema are never dropped by this suite.
  await client.query("CREATE SCHEMA IF NOT EXISTS public");
  await client.query("DROP SCHEMA IF EXISTS admin_auth CASCADE");
  await client.query("DROP TABLE IF EXISTS admin_audit_log CASCADE");
  await client.query("DROP TABLE IF EXISTS admin_role_guard CASCADE");
  await applyAdminMigration(client);
  await client.end();
  modules.resetAdminAuthForTests();

  await t.test("first admin initialization is idempotent", async () => {
    const first = await modules.initializeFirstAdmin({ username: "Admin", displayName: "管理员", password: "correct-horse-1", role: "admin" });
    assert.equal(first.ok, true);
    const second = await modules.initializeFirstAdmin({ username: "admin", displayName: "管理员", password: "correct-horse-1", role: "admin" });
    assert.deepEqual(second, { ok: false, code: "ALREADY_INITIALIZED" });
    const rows = await db.select({ id: modules.adminUser.id }).from(modules.adminUser);
    assert.equal(rows.length, 1);
  });

  await t.test("editor fixture is created by local CLI logic", async () => {
    const editor = await modules.createStaff({ username: "editor", displayName: "编辑", password: "correct-horse-2", role: "editor" });
    assert.equal(editor.ok, true);
  });

  await t.test("login response is filtered and cookie is scoped", async () => {
    const { response, cookie } = await login("admin", "correct-horse-1");
    adminCookie = cookie;
    const body = await response.text();
    assert.equal(body.includes("token"), false);
    assert.equal(body.includes("admin.invalid"), false);
    const setCookie = response.headers.getSetCookie().find(value => value.startsWith("dsh-admin.session_token="));
    assert.ok(setCookie);
    assert.match(setCookie, /Path=\/admin(?:;|$)/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    assert.match(setCookie, /Max-Age=2592000/);
    assert.doesNotMatch(setCookie, /Domain=/);
  });

  await t.test("public site cookie cannot open the console", async () => {
    const response = await modules.session.GET(withCookie("better-auth.session_token=site-session", "/admin/api/session"));
    assert.equal(response.status, 401);
  });

  await t.test("cross-origin login is rejected before credential checks", async () => {
    const response = await modules.login.POST(loginRequest("admin", "correct-horse-1", { origin: "http://evil.example" }));
    assert.equal(response.status, 403);
  });

  await t.test("editor can read the workbench but not audit", async () => {
    const editor = await login("editor", "correct-horse-2");
    editorCookie = editor.cookie;
    assert.equal((await modules.overview.GET(withCookie(editorCookie, "/admin/api/overview"))).status, 200);
    assert.equal((await modules.audit.GET(withCookie(editorCookie, "/admin/api/audit"))).status, 403);
    assert.equal((await modules.audit.GET(withCookie(adminCookie, "/admin/api/audit"))).status, 200);
  });

  await t.test("persistent failure budget blocks the sixth attempt", async () => {
    const missing = "missing-" + Date.now().toString(36);
    for (let index = 0; index < 5; index++) {
      const response = await modules.login.POST(loginRequest(missing, "wrong-password"));
      assert.equal(response.status, 401);
    }
    const blocked = await modules.login.POST(loginRequest(missing, "wrong-password"));
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get("Retry-After")) > 0);
    const rows = await db.select({ count: modules.adminRateLimit.count }).from(modules.adminRateLimit);
    assert.ok(rows.length > 0);
    assert.equal((await modules.login.POST(loginRequest("editor", "correct-horse-2"))).status, 200);
  });

  await t.test("session checks renew the cookie and database once per day, even past day 30", async () => {
    const { cookie } = await login("admin", "correct-horse-1");
    const request = () => withCookie(cookie, "/admin/api/session");
    const identity = await modules.readAdminSession(request());
    assert.ok(identity);
    const day = 24 * 60 * 60 * 1000;
    const now = Date.now();
    const target = eq(modules.adminSession.id, identity.sessionId);
    await db.update(modules.adminSession).set({
      createdAt: new Date(now - 40 * day),
      expiresAt: new Date(now + day),
    }).where(target);
    const renewed = await modules.session.GET(request());
    assert.equal(renewed.status, 200);
    assert.equal(cookieOf(renewed), cookie);
    assert.match(renewed.headers.getSetCookie()[0], /Max-Age=2592000/);
    const [stored] = await db.select().from(modules.adminSession).where(target);
    assert.ok(stored.expiresAt.getTime() >= now + 30 * day);
    assert.equal((await renewed.json()).expiresAt, stored.expiresAt.toISOString());
    const fresh = await modules.session.GET(request());
    assert.equal(fresh.status, 200);
    assert.deepEqual(fresh.headers.getSetCookie(), []);
    await db.update(modules.adminSession).set({ expiresAt: new Date(now - 1000) }).where(target);
    assert.equal((await modules.session.GET(request())).status, 401);
  });

  await t.test("only live sessions from the old idle policy can upgrade", async () => {
    for (const idleMinutes of [31, 10]) {
      const { cookie } = await login("admin", "correct-horse-1");
      const request = () => withCookie(cookie, "/admin/api/session");
      const identity = await modules.readAdminSession(request());
      assert.ok(identity);
      const hour = 60 * 60 * 1000;
      const now = Date.now();
      await db.update(modules.adminSession).set({
        createdAt: new Date(now - hour),
        expiresAt: new Date(now + 7 * hour),
        lastSeenAt: new Date(now - idleMinutes * 60 * 1000),
      }).where(eq(modules.adminSession.id, identity.sessionId));
      const response = await modules.session.GET(request());
      assert.equal(response.status, idleMinutes === 31 ? 401 : 200);
      if (idleMinutes === 10) assert.equal(cookieOf(response), cookie);
    }
  });

  await t.test("logout revokes the server session and is audited", async () => {
    const { cookie } = await login("admin", "correct-horse-1");
    const response = await modules.logout.POST(new Request(origin + "/admin/api/auth/logout", {
      method: "POST",
      headers: { origin, host: "127.0.0.1:3221", cookie, "content-type": "application/json" },
      body: "{}",
    }));
    assert.equal(response.status, 200);
    const token = cookie.slice("dsh-admin.session_token=".length);
    const sessions = await db.select().from(modules.adminSession).where(eq(modules.adminSession.token, token));
    assert.equal(sessions.length, 0);
    assert.equal((await modules.session.GET(withCookie(cookie, "/admin/api/session"))).status, 401);
    const events = await db.select().from(modules.adminAuditLog).where(eq(modules.adminAuditLog.action, "auth.logout"));
    assert.ok(events.some(event => event.result === "success"));
  });

  await t.test("audit rows cannot be updated or deleted", async () => {
    await assert.rejects(() => db.execute(sql`delete from admin_audit_log`));
    await assert.rejects(() => db.execute(sql`update admin_audit_log set reason = 'rewritten'`));
  });

  await t.test("audit trail contains initialization, success, failure and logout without secrets", async () => {
    const rows = await db.select().from(modules.adminAuditLog);
    const actions = new Set(rows.map(row => row.action));
    for (const action of ["admin.init", "auth.login.success", "auth.login.failure", "auth.logout"]) assert.ok(actions.has(action), action);
    const text = JSON.stringify(rows);
    assert.equal(text.includes("correct-horse"), false);
    assert.equal(text.includes("session_token"), false);
  });
});

after(async () => {
  if (modules) await modules.closeAdminDatabase();
});
