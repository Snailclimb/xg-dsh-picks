import assert from "node:assert/strict";
import { test } from "node:test";
import editorial from "../../content/plugins/editorial.json";
import { editorialRecord, type Observations } from "./schema";
import { publicationEligibilityProblems } from "./publication-eligibility";

const entry = editorialRecord.array().parse(editorial).find(row => row.publicationStatus === "published")!;
function snapshot(stars: number): Observations {
  return { schemaVersion: 1, plugins: {}, repositories: { [String(entry.mapping.repoId)]: { repository: {
    sourceUrl: `https://api.github.com/repositories/${entry.mapping.repoId}`, fetchedAt: new Date().toISOString(),
    lastSuccessAt: new Date().toISOString(), status: "ok", errorCode: null,
    value: { repoId: entry.mapping.repoId!, canonicalRepositoryUrl: entry.mapping.repositoryUrl,
      owner: "example", stars, archived: false, repositoryPushedAt: null, defaultBranch: "main", license: null },
  } } } };
}

test("50 Star applies equally to manual entries and the existing release", () => {
  assert.equal(publicationEligibilityProblems([entry], snapshot(49)).length, 1);
  assert.deepEqual(publicationEligibilityProblems([entry], snapshot(50)), []);
  assert.deepEqual(publicationEligibilityProblems([{ ...entry, publicationStatus: "unpublished" }], snapshot(0)), []);
});

test("missing or failed metrics never become a zero or reuse a stale success", () => {
  assert.match(publicationEligibilityProblems([entry], { schemaVersion: 1, plugins: {}, repositories: {} })[0].message, /尚未成功核实/);
  const data = snapshot(500);
  data.repositories[String(entry.mapping.repoId)].repository!.status = "error";
  assert.match(publicationEligibilityProblems([entry], data)[0].message, /查询失败不视为 0/);
  data.repositories[String(entry.mapping.repoId)].repository!.status = "not-modified";
  assert.deepEqual(publicationEligibilityProblems([entry], data), []);
});

test("file publication cannot overwrite the catalog with a below-threshold release", async () => {
  const { mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { publishCatalog } = await import("./catalog");
  const { reviews } = await import("./schema");
  const approval = await import("../../data/candidates/reviews.json");
  const decisions = reviews.parse(approval.default).filter(row => row.candidateId === entry.candidateId);
  const folder = await mkdtemp(join(tmpdir(), "catalog-star-gate-"));
  const path = join(folder, "catalog.json");
  try {
    await writeFile(path, '"previous catalog"');
    await assert.rejects(publishCatalog(path, [entry], decisions, snapshot(49)), /低于统一收录门槛/);
    assert.equal(await readFile(path, "utf8"), '"previous catalog"');
    assert.equal((await publishCatalog(path, [entry], decisions, snapshot(50))).plugins.length, 1);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
