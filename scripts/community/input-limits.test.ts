import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { GET as getMe } from "../../src/app/api/plugins/[id]/me/route";
import { discussionOwnershipBatches } from "../../src/components/community/discussion-data";
import { RequestBudget, requestSource } from "../../src/server/community/request-budget";
import { jsonBody } from "../../src/server/community/http";
import { profileInput } from "../../src/server/community/validation";
import { normalizeProfileName, profileChanges, validProfileName } from "../../src/lib/profile";

test("concurrent admission respects budget and resets only at expiry", async () => {
  const budget = new RequestBudget();
  const limits = [{ key: "one", max: 10 }];
  const results = await Promise.all(Array.from({ length: 100 }, async () => budget.take(limits, 1000)));
  assert.equal(results.filter(result => result === 0).length, 10);
  assert.equal(budget.take(limits, 60_999), 1);
  assert.equal(budget.take(limits, 61_000), 0);
});
test("capacity exhaustion cannot evict live counters and bypass limits", () => {
  const budget = new RequestBudget(1);
  const one = { key: "one", max: 1 };
  const two = { key: "two", max: 1 };
  assert.equal(budget.take([one], 0), 0);
  assert.equal(budget.take([two], 1), 60);
  assert.equal(budget.take([one], 1), 60);
  assert.equal(budget.take([two], 60_000), 0);
});
test("source and global quotas charge only admitted requests", () => {
  const budget = new RequestBudget();
  const global = { key: "global", max: 2 };
  const first = { key: "first", max: 1 };
  const second = { key: "second", max: 1 };
  const third = { key: "third", max: 1 };
  assert.equal(budget.take([global, first], 0), 0);
  assert.equal(budget.take([global, first], 1000), 59);
  assert.equal(budget.take([global, second], 1000), 0);
  assert.equal(budget.take([global, third], 2000), 58);
  assert.equal(budget.take([global, third], 60_000), 0);
});
test("insufficient capacity for both counters leaves quota available", () => {
  const budget = new RequestBudget(2);
  const global = { key: "global", max: 2 };
  const first = { key: "first", max: 2 };
  const second = { key: "second", max: 1 };
  assert.equal(budget.take([global, first], 0), 0);
  assert.equal(budget.take([global, second], 1), 60);
  assert.equal(budget.take([global, first], 2), 0);
});
test("comment ownership sends every ID in batches accepted by the actual route", async (t) => {
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = { ...env, PUBLIC_CATALOG_MODE: "file", BETTER_AUTH_URL: "" };
  const origin = "https://community.example.test";
  const pluginId = "featherhunter-dsh-prompt";
  const endpoint = "/api/plugins/" + pluginId;
  const ids = Array.from({ length: 100 }, () => randomUUID());
  const batches = [...discussionOwnershipBatches(endpoint, origin, ids)];
  assert.ok(batches.length > 1);
  assert.deepEqual(batches.flatMap(batch => batch.ids), ids);
  for (const batch of batches) {
    const request = new Request(batch.url);
    assert.deepEqual(new URL(request.url).searchParams.getAll("comment"), batch.ids);
    const response = await getMe(request, { params: Promise.resolve({ id: pluginId }) });
    assert.equal(response.status, 200);
  }
  assert.deepEqual([...discussionOwnershipBatches(endpoint, origin, [])], [{ url: origin + endpoint + "/me", ids: [] }]);
});
test("client forwarding headers are ignored without explicit trust", () => {
  const request = new Request("https://example.test", { headers: { "x-real-ip": "192.0.2.1", "x-forwarded-for": "192.0.2.2, 192.0.2.3" } });
  assert.equal(requestSource(request), "shared");
  assert.equal(requestSource(request, "x-real-ip"), "192.0.2.1");
  assert.equal(requestSource(request, "x-forwarded-for"), "shared");
});
function body(value: string, length?: string) {
  return new Request("https://example.test", { method: "POST", body: value, headers: { "content-type": "application/json", ...(length === undefined ? {} : { "content-length": length }) } });
}
test("JSON reader rejects oversized actual bodies and invalid declared lengths", async () => {
  assert.deepEqual(await jsonBody(body('{"ok":true}')), { ok: true });
  for (const request of [body('"' + "a".repeat(16384) + '"', "2"), body("{}", "-1"), body("{}", "abc"), body("{")]) {
    await assert.rejects(jsonBody(request), { code: "INVALID_INPUT" });
  }
});
test("slow body is cancelled at deadline", async () => {
  let cancelled = false;
  const stream = new ReadableStream({ cancel() { cancelled = true; } });
  const request = new Request("https://example.test", { method: "POST", headers: { "content-type": "application/json" }, body: stream, duplex: "half" } as RequestInit);
  await assert.rejects(jsonBody(request, 10), { code: "INVALID_INPUT" });
  assert.equal(cancelled, true);
});
test("profile UI and server share normalization and invalid-character rules", () => {
  for (const value of ["有效昵称", " e\u0301 ", "", " ", "a".repeat(25), "a\u202eb", "a\u0000b", "\ud800"]) {
    const valid = validProfileName(normalizeProfileName(value));
    assert.equal(profileInput.safeParse({ name: value }).success, valid);
  }
});
test("an unchanged legacy nickname does not prevent changing or resetting an avatar", () => {
  for (const name of ["甲".repeat(25), "a\u202eb", ""]) {
    const current = { name, avatarPreset: "cat" } as const;
    const update = profileChanges(current, { name, avatarPreset: "rocket" });
    assert.deepEqual(update, { avatarPreset: "rocket" });
    assert.deepEqual(profileInput.parse(update), { avatarPreset: "rocket" });
    assert.deepEqual(profileChanges(current, { name }), { avatarPreset: null });
    assert.equal(profileChanges(current, { name: "乙".repeat(25), avatarPreset: "rocket" }), null);
    assert.deepEqual(profileChanges(current, { name: " e\u0301 " }), { name: "é", avatarPreset: null });
  }
});
