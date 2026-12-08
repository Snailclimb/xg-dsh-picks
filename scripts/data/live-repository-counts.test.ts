import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Report } from "./report";
import type { Editorial } from "./schema";
import { readJson, writeJson } from "./storage";
import { refreshRepositoryCounts } from "./live-repository-counts";

test("issue counts keep the last verified sample on source mismatch and skip confirmed repositories", async t => {
  const dir = await mkdtemp(join(tmpdir(), "dsh-issue-counts-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "counts.json");
  const old = { forks: 7, openIssues: 9, checkedAt: "2020-01-01T00:00:00.000Z" };
  await writeJson(path, { 1: old });
  const plugin = { mapping: { repoId: 1, repositoryUrl: "https://github.com/example/plugin" } } as Editorial;
  const response = (id: number) => async () => Response.json({ data: { r0: { databaseId: id, forkCount: 2, issues: { totalCount: 0 } } } });
  const report = new Report();
  await refreshRepositoryCounts(path, [plugin], report, "test", response(2));
  assert.equal(report.rows[0]?.status, "failed");
  assert.deepEqual(await readJson(path), { 1: old });
  assert.equal(await refreshRepositoryCounts(path, [plugin, plugin], report, "test", response(1)), 1);
  assert.equal((await readJson(path) as Record<string, typeof old>)["1"].openIssues, 0);
  assert.equal(await refreshRepositoryCounts(path, [plugin], report, "test", response(1)), 0);
});
