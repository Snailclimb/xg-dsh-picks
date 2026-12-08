import assert from "node:assert/strict";
import { test } from "node:test";
import editorial from "../../content/plugins/editorial.json";
import decisions from "../../data/candidates/reviews.json";
import { editorialRecord, reviews } from "../data/schema";
import type { ReleaseInputPackage } from "../../src/server/catalog/schema";
import { activityCutoff, auditRelease } from "./audit";

test("activity cutoff uses Shanghai calendar months and clamps short months", () => {
  assert.equal(activityCutoff("2026-04-30T06:00:00Z"), "2026-02-28");
  assert.equal(activityCutoff("2024-04-30T06:00:00Z"), "2024-02-29");
  assert.equal(activityCutoff("2026-12-31T17:00:00Z"), "2026-11-01");
});

test("audit covers all published units, shares repository requests and separates failed checks from low stars", async () => {
  const all = editorialRecord.array().parse(editorial).filter(e => e.publicationStatus === "published");
  const first = all[0];
  const other = all.find(e => e.mapping.repoId !== first.mapping.repoId)!;
  const pkg: ReleaseInputPackage = {
    schemaVersion: 1, baselineReleaseId: null, sourceCommit: "a".repeat(40), generatedAt: new Date().toISOString(),
    editorial: [first, { ...first, id: "second-unit", mapping: { ...first.mapping, subpath: "second" } },
      other, { ...other, id: "off", publicationStatus: "unpublished" }],
    groups: [], reviews: reviews.parse(decisions).filter(r => r.pluginId === first.id || r.pluginId === other.id),
    assets: {}, icons: { authorLogos: {}, iconByPlugin: {} }, affectedPluginIds: [], dataFingerprint: "",
    observation: { id: "fixture", snapshot: { schemaVersion: 1, plugins: {}, repositories: {} } },
    selected: { pluginRevisionIds: [], groupRevisionIds: [] },
  };
  let queries = 0;
  const { rows } = await auditRelease(pkg, false, async url => {
    queries++;
    if (url === other.mapping.repositoryUrl) throw new Error("HTTP_404");
    return { sourceUrl: url, lastSuccessAt: pkg.generatedAt, fetchedAt: pkg.generatedAt, status: "ok", errorCode: null,
      value: { canonicalRepositoryUrl: url, repoId: first.mapping.repoId!, stars: 49, owner: "test",
        defaultBranch: "main", license: null, archived: false, repositoryPushedAt: null } };
  });
  assert.equal(queries, 2);
  assert.deepEqual(rows.map(r => r.id), [first.id, "second-unit", other.id]);
  assert.ok(rows[0].issues.some(i => i.rule === "Star" && i.status === "不符合"));
  assert.ok(rows[0].issues.some(i => i.rule === "仓库活跃度" && i.status === "待核实"));
  assert.ok(rows[1].issues.some(i => i.rule === "分组关系"));
  assert.ok(rows[2].issues.some(i => i.rule === "仓库指标" && i.status === "待核实"));
  assert.ok(!rows[2].issues.some(i => i.rule === "Star"));
  const frozen = await auditRelease(pkg, true, async () => { assert.fail("snapshot lookup reached network"); });
  assert.ok(frozen.rows.every(r => r.issues.some(i => i.rule === "仓库指标")));

  const at = "2026-11-29T03:00:00Z";
  const boundaries = await auditRelease(pkg, false, async url => {
    const older = url === other.mapping.repositoryUrl;
    return { sourceUrl: url, lastSuccessAt: at, fetchedAt: at, status: "ok", errorCode: null,
      value: { canonicalRepositoryUrl: url, repoId: (older ? other : first).mapping.repoId!, stars: older ? 99 : 100,
        owner: "test", defaultBranch: "main", license: null, archived: false,
        repositoryPushedAt: older ? "2026-09-28T15:59:59Z" : "2026-09-28T16:00:00Z" } };
  }, at);
  const repoRules = (r: typeof rows[number]) => r.issues.filter(i => ["Star", "仓库活跃度"].includes(i.rule)).map(i => i.rule);
  assert.deepEqual(repoRules(boundaries.rows[0]), []);
  assert.deepEqual(repoRules(boundaries.rows[2]), ["Star", "仓库活跃度"]);
});
