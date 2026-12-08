import assert from "node:assert/strict";
import test from "node:test";
import { defaultCron, scheduleOccurrence } from "../../src/server/repository-sync/config";
import type { Editorial } from "./schema";
import { releasedMetrics } from "./collection-batches";

const at = (time: string) => Date.parse("2026-12-05T" + time + ":00+08:00");

test("the Shanghai schedule has exactly nine ticks, skipping 05:30 and rolling over at midnight", () => {
  let previous = new Date(at("00:00"));
  for (const time of ["03:00", "03:30", "04:00", "04:30", "05:00", "10:00", "10:30", "11:00", "11:30"]) {
    const next = scheduleOccurrence(defaultCron, "next", previous);
    assert.equal(+next, at(time));
    assert.equal(+scheduleOccurrence(defaultCron, "prev", new Date(+next + 1)), +next);
    previous = next;
  }
  assert.equal(+scheduleOccurrence(defaultCron, "next", previous), at("03:00") + 86_400_000);
});

test("five metadata batches and four balanced download batches share a deterministic plan", () => {
  const plugins = Array.from({ length: 250 }, (_, i) => ({
    mapping: { repoId: i + 1, npm: i < 175
      ? { state: "confirmed", name: i < 105 ? "ordinary-" + i : "@scope/p-" + i }
      : { state: "none" } },
  })) as Editorial[];
  const plan = (time: string) => releasedMetrics([...plugins, plugins[0]], at(time));
  assert.equal(plan("02:59").repositories.size, 0);
  for (const [i, time] of ["03:00", "03:30", "04:00", "04:30", "05:00"].entries()) {
    const scope = plan(time);
    assert.equal(scope.repositories.size, (i + 1) * 50);
    assert.equal(scope.versions.size, (i + 1) * 35);
    assert.equal(scope.downloads.size, 0);
  }
  let previous = plan("09:59").downloads;
  for (const [i, time] of ["10:00", "10:30", "11:00", "11:30"].entries()) {
    const scope = plan(time);
    assert.deepEqual(scope, releasedMetrics([...plugins].reverse(), at(time)));
    const added = [...scope.downloads].filter(name => !previous.has(name));
    const single = added.filter(name => name.startsWith("@")).length;
    assert.equal(single + Math.ceil((added.length - single) / 50), i === 0 ? 19 : 18);
    previous = scope.downloads;
  }
  assert.equal(previous.size, 175);
});
