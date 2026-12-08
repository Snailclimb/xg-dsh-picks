import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { closeDatabase } from "../../src/server/community/db";
import { getFeedback, handleFeedback, listFeedback } from "../../src/server/community/feedback";
import { assertTestEnvironment, makeTestUser, testSessions } from "./test-sessions";

const origin = assertTestEnvironment();
const pluginId = "featherhunter-dsh-prompt";
const proposal = { kind: "submission", repositoryUrl: "https://GitHub.com/example/synthetic.git/",
  summary: "<b>仅供验收</b>", evidence: "http://127.0.0.1:1/not-requested", subpath: "packages/dsh", npmPackage: "@example/dsh" };
const correction = { kind: "correction", pluginId, issue: "更新示例路径", evidence: "合成证据" };
type Person = Awaited<ReturnType<typeof makeTestUser>>;
let auth: Awaited<ReturnType<typeof testSessions>>;
let a: Person;
let b: Person;

before(async () => {
  auth = await testSessions();
  a = await makeTestUser(auth, "反馈甲");
  b = await makeTestUser(auth, "反馈乙");
});
after(async () => {
  for (const person of [a, b]) if (person) await auth.deleteUser(person.user.id);
  await closeDatabase();
});

async function post(body: object, options: { person?: Person; owner?: string | null; site?: string; key?: string } = {}) {
  const headers = new Headers({ Origin: options.site ?? origin, "Content-Type": "application/json",
    "Idempotency-Key": options.key ?? randomUUID() });
  if (options.person) {
    headers.set("Cookie", options.person.login.headers.get("cookie")!);
    if (options.owner !== null) headers.set("X-Account-Id", options.owner ?? options.person.user.id);
  }
  const res = await fetch(origin + "/api/feedback", { method: "POST", headers, body: JSON.stringify(body) });
  return { status: res.status, headers: res.headers, value: await res.json() };
}

test("feedback validates input and origin, isolates writers, and persists idempotent receipts with a shared limit", async () => {
  assert.equal((await post(proposal)).status, 401);
  assert.equal((await post(proposal, { person: a, site: "https://example.test" })).status, 403);
  assert.equal((await post(proposal, { person: b, owner: a.user.id })).status, 409);
  assert.equal((await post(proposal, { person: a, owner: null })).status, 409);
  const invalid = [
    { repositoryUrl: "https://github.com@elsewhere.test/a/b" }, { repositoryUrl: "https://github.com/a/../repo" },
    { repositoryUrl: "https://github.com/a/b/issues" }, { npmPackage: "git+https://github.com/a/b" },
    { subpath: "/root" }, { subpath: "C:/root" }, { subpath: "packages/../outside" }, { repositoryUrl: " " },
    { evidence: "x".repeat(17000) }, { userId: b.user.id },
  ];
  for (const patch of invalid) assert.equal((await post({ ...proposal, ...patch }, { person: a })).status, 400);
  assert.equal((await post({ ...correction, pluginId: "unknown" }, { person: a })).status, 404);

  const key = randomUUID();
  const simultaneous = await Promise.all([post(proposal, { person: a, key }), post(proposal, { person: a, key })]);
  assert.deepEqual(simultaneous.map(row => row.status).sort(), [200, 201]);
  const id = simultaneous[0].value.id;
  assert.deepEqual(simultaneous[1].value, { id });
  assert.match(simultaneous[0].headers.get("cache-control")!, /private, no-store/);
  assert.equal((await post({ ...proposal, summary: "已改" }, { person: a, key })).status, 409);
  const row = await getFeedback(id);
  assert.deepEqual(row.input, { ...proposal, repositoryUrl: "https://github.com/example/synthetic" });
  assert.ok((await listFeedback("pending")).some(item => item.id === id));
  assert.equal((await fetch(origin + "/api/feedback")).status, 401);

  const more = await Promise.all(Array.from({ length: 5 }, () => post(correction, { person: a })));
  assert.deepEqual(more.map(r => r.status).sort(), [201, 201, 201, 201, 429]);
  assert.ok(Number(more.find(r => r.status === 429)!.headers.get("retry-after")) > 0);
  assert.equal((await post(proposal, { person: a, key })).status, 200);
  assert.equal((await post(correction, { person: b, key })).status, 201);
  const minimal = await post({ kind: "submission", repositoryUrl: "example/synthetic" }, { person: b });
  assert.equal(minimal.status, 201);
  assert.deepEqual((await getFeedback(minimal.value.id)).input, { kind: "submission",
    repositoryUrl: "https://github.com/example/synthetic", summary: "", evidence: "", subpath: "", npmPackage: null });
  await handleFeedback(id, "resolved", "测试处理者", "已核对合成资料");
  assert.equal((await getFeedback(id)).status, "resolved");
  await assert.rejects(handleFeedback(id, "rejected", "测试处理者", "重复处理"));
});
