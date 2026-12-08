import assert from "node:assert/strict";
import test from "node:test";
import { decodeAuditCursor, encodeAuditCursor, sanitizeAuditDetail } from "../../src/server/admin/audit";
import {
  adminClientAllowed,
  adminLoginLimits,
  adminOrigin,
  adminRequestSource,
  normalizeAdminUsername,
  safeAdminNext,
  validAdminUsername,
} from "../../src/server/admin/config";
import { AdminError, checkAdminRequest } from "../../src/server/admin/http";
import { assertSafeTestDatabaseUrl } from "./test-db-guard";

const origin = "http://127.0.0.1:3221";

function withSetting(key: string, value: string | undefined, run: () => void) {
  const previous = process.env[key];
  if (value === undefined) delete process.env[key]; else process.env[key] = value;
  try { run(); } finally {
    if (previous === undefined) delete process.env[key]; else process.env[key] = previous;
  }
}

function withOrigin(value: string | undefined, run: () => void) {
  withSetting("ADMIN_AUTH_URL", value, run);
}

function request(path: string, init: { method?: string; origin?: string | null; host?: string; site?: string; type?: string } = {}) {
  const headers = new Headers();
  if (init.origin !== null) headers.set("origin", init.origin ?? origin);
  headers.set("host", init.host ?? "127.0.0.1:3221");
  if (init.site) headers.set("sec-fetch-site", init.site);
  if (init.type) headers.set("content-type", init.type);
  return new Request(new URL(path, origin), { method: init.method ?? "GET", headers, body: init.method === "POST" ? "{}" : undefined });
}

test("adminOrigin accepts explicit loopback origins by default", () => {
  withOrigin(undefined, () => assert.equal(adminOrigin(), undefined));
  for (const value of [
    "http://example.com:3221",
    "https://10.0.0.2:3221",
    "http://127.0.0.1:3221/admin",
    "http://127.0.0.1:3221?x=1",
    "http://user:pass@127.0.0.1:3221",
    "http://127.0.0.1:3221#frag",
    "ftp://127.0.0.1:3221",
  ]) withOrigin(value, () => assert.equal(adminOrigin(), undefined, value));
  for (const value of ["http://127.0.0.1:3221", "http://localhost:3221", "https://[::1]:3221"]) {
    withOrigin(value, () => assert.ok(adminOrigin(), value));
  }
});

test("external admin requires an explicit mode and HTTPS", () => {
  const host = "https://console.example.test";
  withSetting("DSH_ADMIN_CLIENT_IP", "192.0.2.1", () => {
    for (const mode of [undefined, "", "auto", "mtls"]) {
      withSetting("ADMIN_ACCESS_MODE", mode, () => withSetting("DSH_ADMIN_CLIENT_SHA256", undefined, () => {
        withOrigin(host, () => assert.equal(adminOrigin(), undefined));
      }));
    }
    withSetting("ADMIN_ACCESS_MODE", "ip", () => {
      withOrigin("http://console.example.test", () => assert.equal(adminOrigin(), undefined));
    });
  });
});

test("IP mode requires the selected HTTPS origin and exact ingress address", () => {
  const host = "console.example.test";
  const url = "https://" + host;
  withOrigin(url, () => withSetting("ADMIN_ACCESS_MODE", "ip", () => {
    for (const value of [undefined, "0.0.0.0/0"]) {
      withSetting("DSH_ADMIN_CLIENT_IP", value, () => assert.equal(adminOrigin(), undefined));
    }
    withSetting("DSH_ADMIN_CLIENT_IP", "192.0.2.1", () => {
      assert.equal(adminOrigin(), url);
      const req = new Request(url + "/admin/api/session", { headers: { host } });
      req.headers.set("x-forwarded-for", "192.0.2.1");
      assert.throws(() => checkAdminRequest(req, false), AdminError);
      req.headers.set("x-real-ip", "192.0.2.2");
      assert.throws(() => checkAdminRequest(req, false), AdminError);
      req.headers.set("x-real-ip", "192.0.2.1");
      assert.doesNotThrow(() => checkAdminRequest(req, false));
      for (const other of ["other.example.test", host + ":444"]) {
        req.headers.set("host", other);
        assert.throws(() => checkAdminRequest(req, false), AdminError);
        assert.equal(adminClientAllowed("https://" + other, req.headers), false);
      }
    });
  }));
});

test("mTLS mode requires the enrolled fingerprint from the trusted ingress", () => {
  const host = "device.example.test";
  const url = "https://" + host;
  withOrigin(url, () => withSetting("ADMIN_ACCESS_MODE", "mtls", () => {
    for (const value of [undefined, "not-a-fingerprint"]) {
      withSetting("DSH_ADMIN_CLIENT_SHA256", value, () => assert.equal(adminOrigin(), undefined));
    }
    withSetting("DSH_ADMIN_CLIENT_SHA256", "ab".repeat(32), () => {
      assert.equal(adminOrigin(), url);
      const req = new Request(url + "/admin/api/session", { headers: { host, "x-real-ip": "192.0.2.1" } });
      assert.throws(() => checkAdminRequest(req, false), AdminError);
      req.headers.set("x-dsh-client-sha256", "cd".repeat(32));
      assert.throws(() => checkAdminRequest(req, false), AdminError);
      req.headers.set("x-dsh-client-sha256", "ab".repeat(32));
      assert.doesNotThrow(() => checkAdminRequest(req, false));
    });
  }));
});

test("username normalization and validation are shared by limits and login", () => {
  assert.equal(normalizeAdminUsername("  Ａdmin.01  "), "admin.01");
  assert.equal(validAdminUsername("admin.01"), true);
  assert.equal(validAdminUsername("-admin"), false);
  assert.equal(validAdminUsername("ab"), false);
  assert.equal(validAdminUsername("admin name"), false);
});

test("login limits have bounded defaults and overrides", () => {
  const previous = process.env.ADMIN_LOGIN_COMBINATION_LIMIT;
  delete process.env.ADMIN_LOGIN_COMBINATION_LIMIT;
  assert.deepEqual(adminLoginLimits(), { windowSeconds: 900, combination: 5, username: 10, source: 30 });
  process.env.ADMIN_LOGIN_COMBINATION_LIMIT = "2";
  assert.equal(adminLoginLimits().combination, 2);
  process.env.ADMIN_LOGIN_COMBINATION_LIMIT = "0";
  assert.equal(adminLoginLimits().combination, 5);
  if (previous === undefined) delete process.env.ADMIN_LOGIN_COMBINATION_LIMIT;
  else process.env.ADMIN_LOGIN_COMBINATION_LIMIT = previous;
});

test("forwarding headers are ignored unless a trusted header is configured", () => {
  const previous = process.env.ADMIN_TRUSTED_SOURCE_HEADER;
  delete process.env.ADMIN_TRUSTED_SOURCE_HEADER;
  const forwarded = new Request(origin + "/admin/api/session", { headers: { "x-forwarded-for": "203.0.113.4" } });
  assert.equal(adminRequestSource(forwarded), "loopback");
  process.env.ADMIN_TRUSTED_SOURCE_HEADER = "x-real-ip";
  assert.equal(adminRequestSource(new Request(origin + "/", { headers: { "x-real-ip": "203.0.113.4" } })), "203.0.113.4");
  assert.equal(adminRequestSource(new Request(origin + "/", { headers: { "x-real-ip": "not-an-ip" } })), "loopback");
  if (previous === undefined) delete process.env.ADMIN_TRUSTED_SOURCE_HEADER;
  else process.env.ADMIN_TRUSTED_SOURCE_HEADER = previous;
});

test("fixed origin and host checks block cross-site writes", () => withOrigin(origin, () => {
  assert.doesNotThrow(() => checkAdminRequest(request("/admin/api/auth/login", { method: "POST", type: "application/json" }), true));
  assert.throws(() => checkAdminRequest(request("/admin/api/auth/login", { method: "POST", origin: "http://evil.example", type: "application/json" }), true), AdminError);
  assert.throws(() => checkAdminRequest(request("/admin/api/auth/login", { method: "POST", origin: null, type: "application/json" }), true), AdminError);
  assert.throws(() => checkAdminRequest(request("/admin/api/auth/login", { method: "POST", site: "cross-site", type: "application/json" }), true), AdminError);
  assert.throws(() => checkAdminRequest(request("/admin/api/auth/login", { method: "POST", type: "text/plain" }), true), AdminError);
  assert.throws(() => checkAdminRequest(request("/admin/api/auth/login", { method: "POST", host: "localhost:3221", type: "application/json" }), true), AdminError);
  assert.doesNotThrow(() => checkAdminRequest(request("/admin/api/session"), false));
  assert.throws(() => checkAdminRequest(request("/admin/api/session", { origin: "http://evil.example" }), false), AdminError);
  // Next rebuilds request.url internally; only the actual Host header is trusted.
  const rebuilt = new Request("http://internal-next.local/admin/api/session", { headers: { host: "127.0.0.1:3221" } });
  assert.doesNotThrow(() => checkAdminRequest(rebuilt, false));
}));

test("admin next destinations cannot escape the console", () => {
  assert.equal(safeAdminNext(null), "/admin");
  assert.equal(safeAdminNext("/admin/plugins?q=x"), "/admin/plugins?q=x");
  assert.equal(safeAdminNext("/admin/login"), "/admin");
  assert.equal(safeAdminNext("/api/account/session"), "/admin");
  assert.equal(safeAdminNext("//evil.example"), "/admin");
  assert.equal(safeAdminNext("/admin//evil"), "/admin");
  assert.equal(safeAdminNext("/admin\\evil"), "/admin");
});

test("audit details redact secrets and unknown structures", () => {
  assert.deepEqual(sanitizeAuditDetail({
    username: "admin",
    password: "secret",
    sessionToken: "abc",
    nested: { secret: "x" },
    list: [1, "two", { three: 3 }],
    note: "x".repeat(600),
  }), { username: "admin", nested: "[omitted]", list: [1, "two"], note: "x".repeat(500) });
});

test("audit cursors round-trip and reject junk", () => {
  const cursor = { occurredAt: new Date("2026-11-15T04:00:00.000Z"), id: "5b0e8a2a-1c3d-4f5e-8a9b-0c1d2e3f4a5b" };
  const encoded = encodeAuditCursor(cursor);
  assert.deepEqual(decodeAuditCursor(encoded), cursor);
  assert.equal(decodeAuditCursor("not-base64"), null);
  assert.equal(decodeAuditCursor(Buffer.from(JSON.stringify(["x", "y"])).toString("base64url")), null);
});

test("destructive tests require a dedicated loopback database on an explicit safe port", () => {
  const previous = process.env.ADMIN_TEST_ALLOW_RESET;
  process.env.ADMIN_TEST_ALLOW_RESET = "1";
  try {
    assert.deepEqual(assertSafeTestDatabaseUrl("postgresql://dsh:dsh@127.0.0.1:55443/dsh_admin_test"), {
      url: new URL("postgresql://dsh:dsh@127.0.0.1:55443/dsh_admin_test"),
      host: "127.0.0.1", port: "55443", database: "dsh_admin_test",
    });
    for (const value of [
      "postgresql://dsh:dsh@10.0.0.2:55443/dsh_admin_test",
      "postgresql://dsh:dsh@127.0.0.1/dsh_admin_test",
      "postgresql://dsh:dsh@127.0.0.1:55432/dsh_admin_test",
      "postgresql://dsh:dsh@127.0.0.1:55443/dsh_picks",
      "postgresql://dsh:dsh@127.0.0.1:55443/dsh_admin_test_other",
      "postgresql://dsh:dsh@127.0.0.1:55443/dsh_admin_test?host=10.0.0.2",
      "postgresql://dsh:dsh@127.0.0.1:55443/dsh_admin_test#fragment",
    ]) assert.throws(() => assertSafeTestDatabaseUrl(value), value);
    delete process.env.ADMIN_TEST_ALLOW_RESET;
    assert.throws(() => assertSafeTestDatabaseUrl("postgresql://dsh:dsh@127.0.0.1:55443/dsh_admin_test"));
  } finally {
    if (previous === undefined) delete process.env.ADMIN_TEST_ALLOW_RESET;
    else process.env.ADMIN_TEST_ALLOW_RESET = previous;
  }
});
