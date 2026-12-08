import assert from "node:assert/strict";
import { test } from "node:test";
import { isCurrentWorker, currentSince } from "./release-probe.mjs";

test("readiness is bound to the installed release and the running systemd invocation", () => {
  const invocationId = "1".repeat(32);
  const state = { ActiveState: "active", MainPID: "123", InvocationID: invocationId };
  const ready = { invocationId, pid: 123, release: "A" };
  assert.ok(isCurrentWorker(state, ready, "A"));
  assert.equal(isCurrentWorker(state, ready, "B"), false);
  assert.equal(isCurrentWorker(state, { ...ready, pid: 124 }, "A"), false);
  assert.equal(isCurrentWorker(state, { ...ready, invocationId: "2".repeat(32) }, "A"), false);
  assert.equal(isCurrentWorker({ ...state, ActiveState: "activating" }, ready, "A"), false);
});

test("legacy heartbeats must come from after task restoration began", () => {
  const start = Date.now() - 1000;
  assert.ok(currentSince(new Date(start), start));
  assert.equal(currentSince(new Date(start - 1), start), false);
  assert.equal(currentSince("invalid", start), false);
  assert.equal(currentSince(new Date(start + 60000), start), false);
});
