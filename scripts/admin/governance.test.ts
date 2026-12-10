import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { feedbackPath } from "../../src/lib/admin-feedback";
import { parseFeedbackFilters } from "../../src/server/admin/feedback-params";
import { safeFeedbackReturn } from "../../src/server/admin/nav";
import { writeCursor } from "../../src/server/community/validation";

test("feedback filters survive nested encoding and reject unsafe or ambiguous returns", () => {
  const cursor = writeCursor({ id: randomUUID(), createdAt: new Date() });
  const contributor = randomUUID();
  const path = feedbackPath({ status: "resolved", kind: "correction", cursor, contributor });
  const url = new URL("/admin/feedback/id?return=" + encodeURIComponent(path), "https://example.test");
  assert.equal(safeFeedbackReturn(url.searchParams.get("return")!, "pending", true), path);
  const fallback = "/admin/feedback?status=pending";
  assert.equal(safeFeedbackReturn(path, "pending"), fallback);
  const support = feedbackPath({ kind: "support", cursor });
  assert.equal(safeFeedbackReturn(support, "resolved"), support);
  for (const bad of ["//example.test", "/admin/feedback#x", "/admin/feedback?kind=other",
    "/admin/feedback?status=done", "/admin/feedback?cursor=bad", "/admin/feedback?contributor=no",
    "/admin/feedback?kind=support&kind=submission", "/admin/feedback?kind=" + encodeURIComponent("测".repeat(60)),
    "/admin/feedback?q=private", "/admin/feedback?status=pending\n", "/admin/feedback?cursor=" + "A".repeat(501)]) {
    assert.equal(safeFeedbackReturn(bad, "pending", true), fallback, bad);
  }
  assert.throws(() => parseFeedbackFilters({ kind: ["support", "submission"] }, true));
  assert.throws(() => parseFeedbackFilters(new URLSearchParams({ contributor }), false), /FORBIDDEN/);
});

test("audit details are allowlisted by event, bounded and scalar", async () => {
  const { auditDisplayDetail } = await import("../../src/server/admin/audit-display");
  const detail = { kind: "correction", pluginId: "valid-id", role: "editor", token: "secret", email: "a@example.test" };
  assert.deepEqual(auditDisplayDetail("feedback.accept", detail), { kind: "correction", pluginId: "valid-id" });
  assert.deepEqual(auditDisplayDetail("staff.create", detail), { role: "editor" });
  for (const action of ["unknown", "toString", "__proto__", "feedback.resolve"]) assert.deepEqual(auditDisplayDetail(action, detail), {});
  for (const pluginId of [[], null, "a@example.test", { secret: "bad" }, "a".repeat(121)]) {
    assert.deepEqual(auditDisplayDetail("feedback.accept", { pluginId }), {});
  }
});
