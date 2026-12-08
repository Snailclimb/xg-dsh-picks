import assert from "node:assert/strict";

/**
 * HTTP-only acceptance for an already running isolated admin preview.
 *
 *   ADMIN_ACCEPTANCE_ADMIN_USERNAME=... ADMIN_ACCEPTANCE_ADMIN_PASSWORD=... \
 *   ADMIN_ACCEPTANCE_EDITOR_USERNAME=... ADMIN_ACCEPTANCE_EDITOR_PASSWORD=... \
 *   ADMIN_ACCEPTANCE_ALLOW=1 \
 *   npm run admin:accept -- --origin http://127.0.0.1:3221
 *
 * It never creates accounts, never writes to the database, never uses the
 * fixed 3213 preview and never defaults to a password. Passwords come only
 * from the invoking shell environment and are never printed.
 */

function required(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`需要 ${name}`);
  return value;
}

function argument(name: string) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function checkedOrigin() {
  const raw = argument("--origin") ?? process.env.ADMIN_ACCEPTANCE_ORIGIN;
  if (!raw) throw new Error("需要 --origin 或 ADMIN_ACCEPTANCE_ORIGIN");
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("验收地址必须使用 HTTP 或 HTTPS");
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) throw new Error("验收地址必须是回环地址");
  if (!url.port) throw new Error("验收地址必须显式写出临时端口");
  if (url.port === "3213") throw new Error("拒绝验收固定 3213 预览");
  if (Number(url.port) < 1024) throw new Error("验收端口必须是用户态临时端口");
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("验收地址只能包含 origin");
  return url.origin;
}

if (process.env.ADMIN_ACCEPTANCE_ALLOW !== "1") throw new Error("需要 ADMIN_ACCEPTANCE_ALLOW=1");
const origin = checkedOrigin();
const adminName = required("ADMIN_ACCEPTANCE_ADMIN_USERNAME");
const adminPassword = required("ADMIN_ACCEPTANCE_ADMIN_PASSWORD");
const editorName = required("ADMIN_ACCEPTANCE_EDITOR_USERNAME");
const editorPassword = required("ADMIN_ACCEPTANCE_EDITOR_PASSWORD");

let passed = 0;
function ok(name: string) {
  passed++;
  console.log(`PASS ${name}`);
}

function headers(withCookie?: string, extra?: Record<string, string>) {
  return new Headers({ origin, ...(withCookie ? { cookie: withCookie } : {}), ...extra });
}

async function login(username: string, password: string, requestOrigin = origin) {
  const response = await fetch(origin + "/admin/api/auth/login", {
    method: "POST",
    redirect: "manual",
    headers: { origin: requestOrigin, "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const body = await response.json().catch(() => null) as { user?: { username?: string } } | null;
  const setCookie = response.headers.getSetCookie().find(value => value.startsWith("dsh-admin.session_token="));
  return { response, body, cookie: setCookie?.split(";")[0] };
}

async function main() {
  const loginPage = await fetch(origin + "/admin/login", { redirect: "manual" });
  assert.equal(loginPage.status, 200);
  const csp = loginPage.headers.get("content-security-policy") ?? "";
  for (const token of ["nonce-", "frame-ancestors 'none'", "object-src 'none'", "form-action 'self'", "default-src 'self'"]) {
    assert.ok(csp.includes(token), `CSP 缺少 ${token}`);
  }
  assert.match(loginPage.headers.get("cache-control") ?? "", /no-store/);
  assert.match(loginPage.headers.get("x-robots-tag") ?? "", /noindex/);
  const html = await loginPage.text();
  assert.ok(html.includes("后台登录"));
  assert.ok(html.includes("nonce="));
  ok("登录页 CSP、nonce、no-store 与 noindex");

  const crossOrigin = await login(adminName, adminPassword, "http://evil.example");
  assert.equal(crossOrigin.response.status, 403);
  ok("跨域登录被拒绝");

  const siteCookie = await fetch(origin + "/admin/api/session", { headers: headers("better-auth.session_token=site-session") });
  assert.equal(siteCookie.status, 401);
  ok("站点会话无法进入后台");

  const editor = await login(editorName, editorPassword);
  assert.equal(editor.response.status, 200);
  assert.ok(editor.cookie?.startsWith("dsh-admin.session_token="));
  const editorSetCookie = editor.response.headers.getSetCookie().find(value => value.startsWith("dsh-admin.session_token=")) ?? "";
  assert.match(editorSetCookie, /HttpOnly/);
  assert.match(editorSetCookie, /SameSite=Strict/);
  assert.match(editorSetCookie, /Path=\/admin/);
  assert.doesNotMatch(editorSetCookie, /Domain=/);
  const editorBody = JSON.stringify(editor.body);
  assert.equal(editorBody.includes("token"), false);
  assert.equal(editorBody.includes("admin.invalid"), false);
  ok("登录响应脱敏与 Cookie 范围");

  assert.equal((await fetch(origin + "/admin/api/audit", { headers: headers(editor.cookie) })).status, 403);
  assert.equal((await fetch(origin + "/admin/api/overview", { headers: headers(editor.cookie) })).status, 200);
  ok("编辑可读工作台但不可读审计");

  // A non-existent username consumes the failure budget without locking the
  // real editor account.
  const failureUser = "acceptance-missing-" + Date.now().toString(36);
  for (let index = 0; index < 5; index++) {
    const failed = await login(failureUser, "wrong-password");
    assert.equal(failed.response.status, 401);
  }
  const blocked = await login(failureUser, "wrong-password");
  assert.equal(blocked.response.status, 429);
  assert.ok(Number(blocked.response.headers.get("retry-after")) > 0);
  ok("持久化失败预算返回 429");

  const admin = await login(adminName, adminPassword);
  assert.equal(admin.response.status, 200);
  assert.ok(admin.cookie);

  const consolePage = await fetch(origin + "/admin", { headers: headers(admin.cookie), redirect: "manual" });
  assert.equal(consolePage.status, 200);
  assert.ok((await consolePage.text()).includes("概览"));
  ok("管理员后台页面可读");

  const audit = await fetch(origin + "/admin/api/audit?limit=100", { headers: headers(admin.cookie) });
  assert.equal(audit.status, 200);
  const auditBody = await audit.json() as { items: { action: string }[] };
  const actions = new Set(auditBody.items.map(item => item.action));
  for (const action of ["admin.init", "auth.login.success", "auth.login.failure"]) assert.ok(actions.has(action), action);
  assert.match(audit.headers.get("cache-control") ?? "", /no-store/);
  ok("审计包含初始化、成功与失败");

  const overview = await fetch(origin + "/admin/api/overview", { headers: headers(admin.cookie) });
  assert.equal(overview.status, 200);
  const data = await overview.json() as {
    plugins: { total: number };
    candidates: { total: number };
    collection: { runs: unknown[] };
    preview: { state: string; origin: string | null; version: string | null };
  };
  assert.ok(data.plugins.total > 0);
  if (process.env.ADMIN_EXPECT_PREVIEW_REACHABLE === "1") {
    assert.equal(data.preview.state, "reachable");
    assert.match(data.preview.version ?? "", /^[a-f0-9]{64}$/);
    const configured = new URL(process.env.ADMIN_PREVIEW_ORIGIN ?? "http://127.0.0.1:3213");
    if (configured.port) assert.ok(data.preview.origin?.includes(configured.port));
  }
  ok("工作台读取插件、候选、采集与预览状态");

  const logout = await fetch(origin + "/admin/api/auth/logout", {
    method: "POST",
    headers: headers(admin.cookie, { "content-type": "application/json" }),
    body: "{}",
  });
  assert.equal(logout.status, 200);
  const afterLogout = await fetch(origin + "/admin/api/session", { headers: headers(admin.cookie) });
  assert.equal(afterLogout.status, 401);
  ok("退出后同一 Cookie 无法继续访问");

  const adminAgain = await login(adminName, adminPassword);
  assert.equal(adminAgain.response.status, 200);
  const auditAfter = await fetch(origin + "/admin/api/audit?action=auth.logout&result=success", { headers: headers(adminAgain.cookie) });
  assert.equal(auditAfter.status, 200);
  const logoutAudit = await auditAfter.json() as { items: { action: string; result: string }[] };
  assert.ok(logoutAudit.items.some(item => item.action === "auth.logout" && item.result === "success"));
  ok("退出事件留痕且可重新登录");

  console.log(`\n${passed} 项验收通过。`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
