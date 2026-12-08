import { defaultCategories, resolveCategory, type CategoryDefinition } from "../../src/data/category-ids";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { desc, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import sharp from "sharp";
import editorial from "../../content/plugins/editorial.json";
import reviewData from "../../data/candidates/reviews.json";
import groupData from "../../content/plugins/groups.json";
import snapshot from "../../data/observations/snapshot.json";
import { checkEditorial, compileCatalog, published } from "../data/catalog";
import { publicationEligibilityProblems } from "../data/publication-eligibility";
import { repositorySample } from "../tasks/repository-test-fixture";
import { directoryGroups, review as reviewSchema, type Editorial, type Observations, type Review } from "../data/schema";
import { generatedIconManifest } from "../../src/data/plugin-icons";
import { canonicalJson, dataVersion } from "../../src/server/preview-version";
import { catalogDatabase, closeCatalogDatabase } from "../../src/server/catalog/db";
import { materializeIconFor, materializeManifest } from "../../src/server/catalog/materialize";
import { projectRelease } from "../../src/server/catalog/projection";
import { materializePublicRelease } from "../../src/server/catalog/public-release";
import { groupEditsForQuickUnpublish } from "../../src/server/catalog/quick-publish-groups";
import { eraseReleasePlugins } from "../../src/server/catalog/plugin-erasure";
import { fieldDiff } from "../../src/server/catalog/preview";
import { editPublishedIntroduction, introductionFields } from "../../src/server/catalog/introduction";
import { PluginCardIdentity, PluginDetailIntro } from "../../src/components/plugin-summary";
import { PluginIntroduction } from "../../src/components/plugin-introduction";
import type { ReleaseInputPackage } from "../../src/server/catalog/schema";
import type { AdminIdentity } from "../../src/server/admin/auth";
import { createCandidate, normalizeBulkRejectItems, reviewCandidate } from "../../src/server/catalog/candidates";
import { markRolledBack, exportRelease } from "../../src/server/catalog/releases";
import { savePluginDraft, saveGroupDraft, deleteGroupDraft, pluginAction } from "../../src/server/catalog/drafts";
import { catalogCandidate, catalogCategoryRevision, catalogPlugin, catalogRelease, catalogReleaseState } from "../../src/server/catalog/schema";

const seed = checkEditorial(editorial, reviewData);
const groups = directoryGroups.parse(groupData);
const manifest = materializeManifest(generatedIconManifest);

function baselinePackage(): ReleaseInputPackage {
  const catalog = compileCatalog(seed.entries, seed.reviews, snapshot as Observations, "2026-11-14T00:00:00.000Z");
  const fingerprint = dataVersion(catalog.plugins, groups, catalog.plugins.map((plugin) => materializeIconFor(plugin, manifest)));
  return {
    schemaVersion: 1,
    baselineReleaseId: null,
    generatedAt: "2026-11-14T00:00:00.000Z",
    sourceCommit: "abc7f0b213c09e3def858faa283e8defee52835f",
    editorial: seed.entries,
    reviews: seed.reviews,
    groups,
    icons: manifest,
    assets: {},
    observation: { id: "00000000-0000-4000-8000-000000000000", snapshot: snapshot as Observations },
    selected: { pluginRevisionIds: [], groupRevisionIds: [] },
    affectedPluginIds: [],
    dataFingerprint: fingerprint,
  };
}

test("seed projection adds collection dates and archive signals to the historical catalog", () => {
  const pkg = baselinePackage();
  const catalog = compileCatalog(seed.entries, seed.reviews, snapshot as Observations, pkg.generatedAt);
  const historical = catalog.plugins.map(({ addedAt, ...plugin }) => {
    assert.ok(addedAt);
    if (plugin.metrics.github) {
      const { archived, ...github } = plugin.metrics.github;
      void archived;
      return { ...plugin, metrics: { ...plugin.metrics, github } };
    }
    return plugin;
  });
  assert.notEqual(dataVersion(historical, groups, historical.map(plugin => materializeIconFor(plugin, manifest))),
    pkg.dataFingerprint, "collection dates and archive signals must affect the fingerprint");
});

test("jsonb round-trip does not change the public fingerprint", () => {
  const pkg = baselinePackage();
  const round = JSON.parse(JSON.stringify(pkg)) as ReleaseInputPackage;
  const projection = projectRelease({
    baseline: round, revisions: [], groupRevisions: [], reviewRows: [], candidateIdentities: {},
    logoAssets: {}, observation: round.observation.snapshot, generatedAt: round.generatedAt,
  });
  assert.equal(projection.blockers.length, 0);
  assert.equal(projection.fingerprint, pkg.dataFingerprint);
});

test("runtime versions retain the frozen public payload through JSONB and reject a changed payload", () => {
  const baseline = baselinePackage();
  const original = materializePublicRelease(baseline, baseline.dataFingerprint);
  const saved = canonicalJson({ ...baseline, publicPluginsJson: JSON.stringify(original.plugins) }) as ReleaseInputPackage;
  assert.deepEqual(materializePublicRelease(saved, baseline.dataFingerprint), original);
  const changed = original.plugins.map((plugin, index) => index === 0 ? { ...plugin, featured: "unverified" } : plugin);
  assert.throws(() => materializePublicRelease({ ...saved, publicPluginsJson: JSON.stringify(changed) }, baseline.dataFingerprint), /FINGERPRINT_MISMATCH/);
});

test("erasure redacts the historical package and recomputes its public fingerprint", () => {
  const baseline = baselinePackage();
  const ids = new Set(["132wbl-cyber-aurora", "173ababah-dsh-ctl-desktop"]);
  const entries = seed.entries.filter(entry => ids.has(entry.id));
  const result = eraseReleasePlugins(baseline, ids, new Set(entries.map(entry => entry.candidateId)), new Set());
  assert.ok(result);
  assert.deepEqual((result.editorial as Editorial[]).map(entry => entry.id),
    seed.entries.filter(entry => !ids.has(entry.id)).map(entry => entry.id));
  assert.ok(entries.every(entry => !JSON.stringify(result).includes(entry.id)));
  assert.ok(materializePublicRelease(result, result.dataFingerprint).plugins.every(plugin => !ids.has(plugin.id)));
});

test("category publication migrates assignments and retains original IDs through chained retirements", () => {
  const baseline = baselinePackage();
  const definitions: CategoryDefinition[] = defaultCategories.map(category => ({ ...category }));
  const target = { id: "analysis-tools", label: "分析工具", task: "", redirectTo: null };
  definitions.find(category => category.id === "research")!.redirectTo = target.id;
  definitions.find(category => category.id === "writing")!.redirectTo = "research";
  definitions.find(category => category.id === "development")!.label = "开发工具";
  definitions.unshift(target);
  const shared = { baseline, revisions: [], groupRevisions: [], reviewRows: [], candidateIdentities: {},
    logoAssets: {}, observation: baseline.observation.snapshot, generatedAt: baseline.generatedAt };
  const result = projectRelease({ ...shared, categoryDraft: definitions });
  assert.deepEqual(result.blockers, []);
  assert.equal(result.categories?.[0].id, target.id);
  assert.equal(resolveCategory(result.categories!, "writing")?.id, target.id);
  assert.equal(resolveCategory(result.categories!, "development")?.label, "开发工具");
  const migrated = seed.entries.filter(plugin => ["writing", "research"].includes(plugin.category));
  assert.ok(migrated.length > 0);
  assert.deepEqual(new Set(result.affectedPluginIds), new Set(migrated.map(plugin => plugin.id)));
  assert.equal(result.editorial.filter(plugin => plugin.category === target.id).length, migrated.length);
  assert.equal(result.catalog?.plugins.length, published(seed.entries).length);
  assert.deepEqual(result.groups, groups);
  assert.notEqual(result.fingerprint, baseline.dataFingerprint);
  const reversed = projectRelease({ ...shared, categoryDraft: [...definitions].reverse() });
  assert.notEqual(reversed.fingerprint, result.fingerprint);
  const circular = definitions.map(category => category.id === "research" ? { ...category, redirectTo: "writing" } : category);
  assert.ok(projectRelease({ ...shared, categoryDraft: circular }).blockers.some(blocker => blocker.path === "categories.research"));
  const revision = revisionRow({ ...seed.entries[0], category: target.id }, "publish");
  const blocked = projectRelease({ ...shared, revisions: [revision] });
  assert.ok(blocked.blockers.some(blocker => blocker.path === "plugin." + revision.pluginId + ".category"));
  const withDraft = projectRelease({ ...shared, revisions: [revision], categoryDraft: definitions });
  assert.deepEqual(withDraft.blockers, []);
});

test("draft diff ignores PostgreSQL jsonb key order", () => {
  const entry = seed.entries[0];
  const source = { ...entry } as Record<string, unknown>;
  const fields: Record<string, unknown> = {};
  for (const key of Object.keys(source).reverse()) {
    if (!["id", "candidateId", "publicationStatus", "verification", "mapping"].includes(key)) fields[key] = source[key];
  }
  assert.deepEqual(fieldDiff(entry, fields, entry.mapping, null, null), []);
});

test("unpublishing a group member is blocked until the group is removed or fixed", () => {
  const pkg = baselinePackage();
  const member = (pkg.editorial as Editorial[]).find((entry) => entry.id === "zhu1090093659-dsh-ssh")!;
  const revision = revisionRow(member, "unpublish");
  const blocked = projectRelease({
    baseline: pkg, revisions: [revision], groupRevisions: [], reviewRows: [], candidateIdentities: {},
    logoAssets: {}, observation: pkg.observation.snapshot, generatedAt: pkg.generatedAt,
  });
  assert.ok(blocked.blockers.some((blocker) => blocker.message.includes("zhu1090093659-dsh-ssh")));

  const tombstone = groupRevision("dsh-web");
  const fixed = projectRelease({
    baseline: pkg, revisions: [revision], groupRevisions: [tombstone], reviewRows: [], candidateIdentities: {},
    logoAssets: {}, observation: pkg.observation.snapshot, generatedAt: pkg.generatedAt,
  });
  assert.ok(!fixed.groups.some((group) => group.id === "dsh-web"));
  assert.ok(!fixed.blockers.some((blocker) => blocker.message.includes("缺成员") && blocker.message.includes("dsh-ssh")));
});

test("quick unpublish updates Automagik with pinned evidence and keeps the other plugins public", () => {
  const baseline = baselinePackage();
  const pluginId = "automagik-si-acp-dsh";
  // Reconstruct the pre-unpublish fixture; these entries are no longer public
  // in the maintained catalog, but the legacy transition remains supported.
  const members = seed.entries.filter(entry => entry.id.startsWith("automagik-si-"));
  const memberIds = members.map(entry => entry.id);
  baseline.editorial = seed.entries.map(entry => memberIds.includes(entry.id)
    ? { ...entry, publicationStatus: "published" as const } : entry);
  baseline.icons = structuredClone(baseline.icons);
  for (const id of memberIds) baseline.icons.iconByPlugin[id] = Object.values(manifest.iconByPlugin)[0];
  baseline.groups = [...baseline.groups, { id: "automagik", kind: "repository", name: "Automagik", memberIds,
    reason: "Legacy test fixture", sources: ["https://github.com/automagik-si/automagik/blob/609a7f1835a83ee8cf848b7df174b292eca21c90/README.md"] }];
  const entry = members.find(entry => entry.id === pluginId)!;
  const [edit] = groupEditsForQuickUnpublish(baseline.groups, pluginId);
  assert.ok(edit);
  const result = projectRelease({
    baseline, revisions: [revisionRow(entry, "unpublish")],
    groupRevisions: [{ ...groupRevision(edit.id), fields: edit }],
    reviewRows: [], candidateIdentities: {}, logoAssets: {},
    observation: baseline.observation.snapshot, generatedAt: baseline.generatedAt,
  });
  assert.deepEqual(result.blockers, []);
  const group = result.groups.find(group => group.id === "automagik")!;
  assert.equal(group.publicationMode, "independent");
  assert.equal(group.memberIds.length, 3);
  assert.equal(group.sources.filter(source => source.includes("/apps/")).length, 3);
  assert.deepEqual(result.affectedPluginIds, [pluginId]);
  assert.equal(result.catalog?.plugins.length, published(baseline.editorial as Editorial[]).length - 1);
  assert.equal(result.editorial.find(entry => entry.id === pluginId)?.publicationStatus, "unpublished");
  assert.ok(group.memberIds.every(id => result.catalog?.plugins.some(plugin => plugin.id === id)));
  assert.throws(() => groupEditsForQuickUnpublish(baseline.groups, "zhu1090093659-dsh-ssh"), { code: "VALIDATION_FAILED" });
  assert.deepEqual(groupEditsForQuickUnpublish([{ ...group, memberIds: group.memberIds.slice(0, 2) }], group.memberIds[0]),
    [{ id: group.id, deleted: true }]);
});

test("rejected duplicate targets stay in review storage and are not exported as pluginId", () => {
  const pkg = baselinePackage();
  const rejected: Review = reviewSchema.parse({
    candidateId: "candidate-duplicate-target",
    identity: { repositoryUrl: "https://github.com/example/duplicate", repoId: 42, subpath: "" },
    status: "rejected",
    reason: "重复条目",
    reviewedAt: "2026-11-14",
    pluginId: null,
    npmPackage: null,
  });
  const projection = projectRelease({
    baseline: pkg, revisions: [], groupRevisions: [],
    reviewRows: [{ candidateId: rejected.candidateId, version: 2, status: "rejected", targetPluginId: "featherhunter-dsh-prompt", sourceMapping: null, reason: rejected.reason }],
    candidateIdentities: { [rejected.candidateId]: rejected.identity },
    logoAssets: {}, observation: pkg.observation.snapshot, generatedAt: pkg.generatedAt,
  });
  const row = projection.reviews.find((review) => review.candidateId === rejected.candidateId)!;
  assert.equal(row.pluginId, null);
  assert.ok(projection.blockers.length === 0);
});

function revisionRow(entry: Editorial, intent: "publish" | "unpublish", version = 1) {
  const { id, candidateId: _candidateId, publicationStatus: _publicationStatus, verification: _verification, mapping, ...fields } = entry;
  return {
    id: "00000000-0000-4000-8000-000000000001", pluginId: id, sourceCandidateId: null, sourceReviewId: null,
    baselineReleaseId: null, state: "ready" as const, version, fields, mapping, icon: { kind: "icon" as const, key: "terminal" as const },
    intent, publishedReleaseId: null, editorId: null, editorName: "test", createdAt: new Date(), updatedAt: new Date(),
  };
}

function groupRevision(groupId: string) {
  return {
    id: "00000000-0000-4000-8000-000000000002", groupId, baselineReleaseId: null, state: "ready" as const, version: 2,
    fields: { id: groupId, deleted: true }, publishedReleaseId: null, editorId: null, editorName: "test",
    createdAt: new Date(), updatedAt: new Date(),
  };
}

/**
 * Reuses the stage 1 destructive-test guard: an explicit allow flag, a
 * dedicated loopback database with an explicit non-production port, and no
 * query/fragment that could override the connection target.
 */
function guardedTestDatabase() {
  const raw = process.env.CATALOG_TEST_DATABASE_URL?.trim();
  if (!raw) return null;
  if (process.env.CATALOG_TEST_ALLOW !== "1") return null;
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("CATALOG_TEST_URL_INVALID"); }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") throw new Error("CATALOG_TEST_URL_INVALID");
  if (!loopback) throw new Error("CATALOG_TEST_LOOPBACK_REQUIRED");
  if (!url.port) throw new Error("CATALOG_TEST_PORT_REQUIRED");
  if (url.port === "55432") throw new Error("CATALOG_TEST_PRODUCTION_PORT_REJECTED");
  if (url.pathname !== "/dsh_catalog_test") throw new Error("CATALOG_TEST_DATABASE_NAME_REQUIRED");
  if (url.search || url.hash) throw new Error("CATALOG_TEST_URL_QUERY_REJECTED");
  return url.toString();
}

const testDb = guardedTestDatabase();

async function guardedDatabase() {
  const db = catalogDatabase();
  const result = await db.execute<{ name: string }>(sql`select current_database() as name`);
  if (result.rows[0]?.name !== "dsh_catalog_test") throw new Error("CATALOG_TEST_DATABASE_MISMATCH");
  return db;
}

before(async () => {
  if (!testDb || process.env.DSH_TEST_DB_MANAGED !== "1") return;
  const originalUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = testDb;
  try {
    const db = await guardedDatabase();
    await migrate(db, { migrationsFolder: "drizzle" });

    // A disposable fixture uses eligible published entries and one synthetic candidate repository.
    const eligible = published(seed.entries).filter(entry => !publicationEligibilityProblems([entry], snapshot as Observations).length);
    const prompt = eligible.find(entry => entry.id === "featherhunter-dsh-prompt");
    const logoPlugin = eligible.find(entry => entry.mapping.repoId !== prompt?.mapping.repoId && manifest.authorLogos[entry.id]);
    assert.ok(prompt && logoPlugin, "Catalog fixture requires the prompt entry and an eligible logo entry");
    const entries = [prompt, logoPlugin];
    const pkg = baselinePackage();
    pkg.editorial = entries;
    pkg.reviews = seed.reviews.filter(review => entries.some(entry => entry.candidateId === review.candidateId));
    pkg.groups = [];
    pkg.icons = {
      authorLogos: { [logoPlugin.id]: manifest.authorLogos[logoPlugin.id] },
      iconByPlugin: { [prompt.id]: manifest.iconByPlugin[prompt.id] },
    };
    const { path } = pkg.icons.authorLogos[logoPlugin.id];
    const bytes = await readFile(join("public", path));
    const { width, height } = await sharp(bytes).metadata();
    pkg.assets[path] = {
      path, width, height, sha256: createHash("sha256").update(bytes).digest("hex"),
      bytesBase64: bytes.toString("base64"), contentType: path.endsWith(".png") ? "image/png" : "image/webp",
    };
    const sample = repositorySample(990001);
    pkg.observation.snapshot = {
      ...pkg.observation.snapshot,
      repositories: {
        ...pkg.observation.snapshot.repositories,
        "990001": { repository: { ...sample, value: { ...sample.value, owner: "example", canonicalRepositoryUrl: "https://github.com/example/stage2-test" } } },
      },
    };
    const { plugins } = compileCatalog(entries, pkg.reviews, pkg.observation.snapshot, pkg.generatedAt);
    pkg.dataFingerprint = dataVersion(plugins, [], plugins.map(plugin => materializeIconFor(plugin, pkg.icons)));
    const id = "catalog-integration-baseline";
    await db.transaction(async tx => {
      await tx.insert(catalogCandidate).values(entries.map(entry => ({
        candidateId: entry.candidateId,
        identity: { repositoryUrl: entry.mapping.repositoryUrl, repoId: entry.mapping.repoId, subpath: entry.mapping.subpath },
        status: "approved" as const,
        pluginId: entry.id,
      })));
      await tx.insert(catalogPlugin).values(entries.map(entry => ({ id: entry.id })));
      await tx.insert(catalogRelease).values({
        id, sourceCommit: pkg.sourceCommit, dataFingerprint: pkg.dataFingerprint, inputPackage: pkg, status: "succeeded",
      });
      await tx.insert(catalogReleaseState).values({ id: true, activeReleaseId: id });
    });
  } finally {
    await closeCatalogDatabase();
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  }
});

test("rollback reopens a category draft frozen against a different release", { skip: !testDb }, async () => {
  process.env.DATABASE_URL = testDb!;
  process.env.CATALOG_EDIT_MODE = "db";
  const db = await guardedDatabase();
  const [original] = await db.select().from(catalogReleaseState);
  const baseline = baselinePackage();
  const originalRelease = "category-rollback-origin";
  const staleRelease = "category-rollback-stale";
  let id: string | undefined;
  try {
    const [draft] = await db.insert(catalogCategoryRevision).values({
      state: "frozen", definitions: defaultCategories.map(category => ({ ...category })),
    }).returning({ id: catalogCategoryRevision.id });
    id = draft.id;
    await db.insert(catalogRelease).values([
      { id: originalRelease, sourceCommit: baseline.sourceCommit, dataFingerprint: baseline.dataFingerprint, inputPackage: baseline, status: "succeeded" },
      { id: staleRelease, sourceCommit: baseline.sourceCommit, dataFingerprint: baseline.dataFingerprint, baselineReleaseId: originalRelease,
        inputPackage: { ...baseline, selected: { ...baseline.selected, categoryRevisionId: id } }, status: "frozen" },
    ]);
    const target = (await db.select().from(catalogRelease)).find(item => item.id !== originalRelease && item.id !== staleRelease)!;
    assert.ok(target, "seed the isolated catalog before testing");
    await markRolledBack({ toReleaseId: target.id, fromReleaseId: originalRelease, actorName: "category-test", reason: "test rollback" });
    const [state] = await db.select().from(catalogReleaseState);
    assert.equal(state.activeReleaseId, target.id);
    assert.equal((await db.select().from(catalogCategoryRevision)).find(row => row.id === id)?.state, "ready");
    assert.equal((await db.select().from(catalogRelease)).find(row => row.id === staleRelease)?.status, "failed");
  } finally {
    if (original) await db.update(catalogReleaseState).set(original);
    await db.execute(sql`delete from catalog_release where id in (${staleRelease}, ${originalRelease})`);
    if (id) await db.execute(sql`delete from catalog_category_revision where id = ${id}`);
    await closeCatalogDatabase();
  }
});

test("database flow: candidate dedup, review, draft conflict, release export", { skip: !testDb }, async () => {
  process.env.DATABASE_URL = testDb!;
  process.env.CATALOG_EDIT_MODE = "db";
  const db = await guardedDatabase();
  try {
    const releases = await db.select().from(catalogRelease).orderBy(desc(catalogRelease.createdAt));
    const baselineRelease = releases.find((release) => release.baselineReleaseId === null);
    if (!baselineRelease) throw new Error("CATALOG_SEED_REQUIRED");
    await db.execute(sql`insert into catalog_release_state (id, active_release_id) values (true, ${baselineRelease.id})
      on conflict (id) do update set active_release_id = ${baselineRelease.id}`);
    const baseline = { release: baselineRelease, pkg: baselineRelease.inputPackage };
    const actor: AdminIdentity = {
      id: "00000000-0000-4000-8000-000000000010", username: "test-admin", name: "测试管理员", role: "admin",
      sessionId: "s", sessionCreatedAt: new Date(), sessionExpiresAt: new Date(Date.now() + 3600_000),
      absoluteExpiresAt: new Date(Date.now() + 3600_000), idleExpiresAt: new Date(Date.now() + 3600_000),
    };
    const identity = { repositoryUrl: "https://github.com/example/stage2-test", repoId: 990001, subpath: "" };
    const key = "test-create-" + Date.now();
    const created = await createCandidate({ identity, npmPackages: [], summary: "测试候选" }, actor, key);
    assert.equal(created.duplicate, false);
    const replay = await createCandidate({ identity, npmPackages: [], summary: "测试候选" }, actor, key);
    assert.deepEqual(replay, created);
    await assert.rejects(createCandidate({ identity, npmPackages: [], summary: "不同内容" }, actor, key),
      (error: { code?: string }) => error.code === "IDEMPOTENCY_CONFLICT");
    const duplicate = await createCandidate({ identity, npmPackages: [], summary: "测试候选" }, actor, key + "-2");
    assert.equal(duplicate.duplicate, true);
    // A same-URL request without the numeric ID must converge on the repo-ID row.
    const alias = await createCandidate({
      identity: { repositoryUrl: identity.repositoryUrl, repoId: null, subpath: "" }, npmPackages: [], summary: "仅 URL",
    }, actor, key + "-url");
    assert.equal(alias.duplicate, true);
    assert.equal(alias.candidateId, created.candidateId);

    const mapping = {
      repositoryUrl: identity.repositoryUrl, repoId: identity.repoId, subpath: "", files: ["README.md", "package.json"],
      npm: { state: "none", name: null, note: "未提供公开包", checkedAt: "2026-11-15" },
    };
    const approved = await reviewCandidate(created.candidateId, {
      version: created.version, decision: "approved", reason: "测试批准", pluginId: "stage2-test-plugin", mapping,
    }, actor, "test-review-" + Date.now());
    assert.ok(approved.draft?.id);

    const fullFields = {
      name: "Stage2 Test", author: "Example", summary: "测试草稿", category: "development", tags: ["测试", "本地"],
      aliases: [], platforms: "DSH Web", cost: "免费", requirements: "无", limitations: "测试", infoSource: "README",
      sourceCheckedAt: "2026-11-15",
    };
    const ready = await savePluginDraft("stage2-test-plugin", {
      version: approved.draft!.version, fields: fullFields, mapping, icon: { kind: "icon", key: "code" }, status: "ready",
    }, actor);
    assert.equal(ready.state, "ready");

    // A concurrent first save on an existing plugin yields a version conflict, not a 503.
    const existing = seed.entries.find((entry) => entry.id === "featherhunter-dsh-prompt")!;
    const results = await Promise.allSettled([
      savePluginDraft(existing.id, { version: 0, fields: {} }, actor),
      savePluginDraft(existing.id, { version: 0, fields: {} }, actor),
    ]);
    assert.equal(results.filter((row) => row.status === "fulfilled").length, 1);
    const failed = results.find((row) => row.status === "rejected") as PromiseRejectedResult;
    assert.equal((failed.reason as { code?: string }).code, "REVISION_CONFLICT");
    const concurrentDraft = (results.find((row) => row.status === "fulfilled") as PromiseFulfilledResult<{ id: string }>).value.id;

    const group = await saveGroupDraft("stage2-test-group", {
      version: 0, fields: { id: "stage2-test-group", name: "测试分组", kind: "suite", memberIds: ["stage2-test-plugin"], sources: [mapping.repositoryUrl + "/blob/" + "a".repeat(40) + "/README.md"], reason: "测试" },
      status: "editing",
    }, actor);
    assert.equal(group.groupId, "stage2-test-group");

    const exported = await exportRelease({
      baselineReleaseId: baseline.release.id,
      pluginRevisions: [{ id: ready.id, version: ready.version }],
      groupRevisions: [],
      commit: baseline.release.sourceCommit,
      note: "测试导出",
    }, actor, "test-export-" + Date.now());
    assert.equal(exported.dataFingerprint.length, 64);
    assert.ok(exported.command.includes("catalog:release"));

    await deleteGroupDraft("stage2-test-group", { version: group.version, reason: "测试清理" }, actor);

    await db.execute(sql`delete from admin_idempotency where actor_id = ${actor.id}`);
    await db.execute(sql`delete from catalog_release where id = ${exported.releaseId}`);
    await db.execute(sql`delete from catalog_plugin_revision where plugin_id = ${"stage2-test-plugin"}`);
    await db.execute(sql`delete from catalog_plugin where id = ${"stage2-test-plugin"}`);
    await db.execute(sql`delete from catalog_group_revision where group_id = ${"stage2-test-group"}`);
    await db.execute(sql`delete from catalog_review where candidate_id = ${created.candidateId}`);
    await db.execute(sql`delete from catalog_candidate where candidate_id = ${created.candidateId}`);
    await db.execute(sql`delete from catalog_plugin_revision where id = ${concurrentDraft}`);
  } finally {
    await closeCatalogDatabase();
  }
});

test("database rejects malformed logo bytes", { skip: !testDb }, async () => {
  process.env.DATABASE_URL = testDb!;
  process.env.CATALOG_EDIT_MODE = "db";
  await guardedDatabase();
  const [state] = await catalogDatabase().select().from(catalogRelease).limit(1);
  if (!state) throw new Error("CATALOG_SEED_REQUIRED");
  const { uploadLogo } = await import("../../src/server/catalog/logos");
  const actor: AdminIdentity = {
    id: "00000000-0000-4000-8000-000000000010", username: "test-admin", name: "测试管理员", role: "admin",
    sessionId: "s", sessionCreatedAt: new Date(), sessionExpiresAt: new Date(Date.now() + 3600_000),
    absoluteExpiresAt: new Date(Date.now() + 3600_000), idleExpiresAt: new Date(Date.now() + 3600_000),
  };
  await assert.rejects(uploadLogo({
    bytes: Buffer.from("<svg></svg>"), contentType: "image/png",
    meta: { sourceUrl: "https://example.com/icon.png", sourceLabel: "测试", basis: "测试", checkedAt: "2026-11-15" }, actor,
  }), (error: { code?: string }) => error.code === "INVALID_IMAGE");
  await closeCatalogDatabase();
});

test("editor submits only changed values and preserves nullable mapping and logos", async () => {
  const { editorSnapshot, editorPayload } = await import("../../src/components/admin/plugin-editor-payload");
  const fields = { name: "原名称", aliases: ["one", "two"], tags: ["甲", "乙"], featured: "推荐", install: { command: "install", environment: "web" } };
  const mapping = { repositoryUrl: "https://github.com/example/repo", repoId: null, subpath: "", files: ["README.md"], npm: { state: "none", name: null, note: "无", checkedAt: "2026-11-15" } };
  const icon = { kind: "logo" as const, sha256: "a".repeat(64), path: "/plugin-icons/old.webp", sourceUrl: "https://example.com/logo", sourceLabel: "来源", basis: "依据", checkedAt: "2026-11-15" };
  const saved = editorSnapshot(fields, mapping, icon);
  assert.deepEqual(editorPayload(saved, saved), { fields: {} });
  const changed = { ...saved, fields: { ...saved.fields, name: "新名称", aliases: "", featured: "", install: { command: "", environment: "" } }, mapping: { ...saved.mapping!, branch: "main" } };
  const payload = editorPayload(changed, saved);
  assert.deepEqual(payload.fields, { name: "新名称", featured: null, aliases: [], install: null });
  assert.equal(payload.mapping?.repoId, null);
  assert.deepEqual(payload.mapping?.files, ["README.md"]);
  assert.equal(payload.icon, undefined);
  const newLogo = { ...saved, icon: { ...icon, sha256: "b".repeat(64), path: "" } };
  assert.equal("path" in editorPayload(newLogo, saved).icon!, false);
});

test("cleared optional fields stay cleared in the release projection", async () => {
  const { mergeDraftFields } = await import("../../src/server/catalog/validation");
  const pkg = baselinePackage();
  const entry = seed.entries.find((value) => value.featured || value.install || value.sourceDocUrl)!;
  const revision = revisionRow(entry, "publish");
  const fields = mergeDraftFields(revision.fields, { featured: null, install: null, sourceDocUrl: null, aliases: [] });
  revision.fields = fields as typeof revision.fields;
  const projected = projectRelease({ baseline: pkg, revisions: [revision], groupRevisions: [], reviewRows: [], candidateIdentities: {}, logoAssets: {}, observation: pkg.observation.snapshot, generatedAt: pkg.generatedAt });
  const result = projected.editorial.find((item) => item.id === entry.id)!;
  assert.ok(result);
  assert.equal(result.featured, undefined);
  assert.equal(result.install, undefined);
  assert.equal(result.sourceDocUrl, undefined);
  assert.deepEqual(result.aliases, []);
});

test("one-line introductions survive publishing and fall back to the body when cleared", () => {
  const entry = published(seed.entries)[0];
  const legacyPayload = { summary: "正文第一行\n\n正文第二段", introImageUrl: null };
  const shortDescription = "一句话说明插件用途";
  const change = introductionFields.parse({ ...legacyPayload, shortDescription: `  ${shortDescription}  ` });
  const edited = editPublishedIntroduction(entry, change);
  const preserved = editPublishedIntroduction(edited, introductionFields.parse(legacyPayload));
  assert.equal(preserved.shortDescription, shortDescription);
  const cleared = editPublishedIntroduction(edited, introductionFields.parse({ ...legacyPayload, shortDescription: null }));
  assert.equal(cleared.shortDescription, undefined);
  assert.equal(introductionFields.safeParse({ ...legacyPayload, shortDescription: "第一行\n第二行" }).success, false);

  for (const record of [edited, cleared]) {
    const catalog = compileCatalog(seed.entries.map(item => item.id === record.id ? record : item),
      seed.reviews, snapshot as Observations, "2026-11-14T00:00:00.000Z");
    const plugin = catalog.plugins.find(item => item.id === record.id)!;
    const card = renderToStaticMarkup(createElement(PluginCardIdentity, { plugin, icon: "图标" }));
    const header = renderToStaticMarkup(createElement(PluginDetailIntro, { plugin, icon: "图标", rating: "评分" }));
    const body = renderToStaticMarkup(createElement(PluginIntroduction, { plugin }));
    assert.ok(card.includes(`<p>${record.shortDescription ?? record.summary}</p>`));
    assert.ok(header.includes(`class="detail-subtitle">${record.shortDescription ?? "正文第一行"}</p>`));
    assert.match(body, /<p>正文第一行<\/p>\s*<p>正文第二段<\/p>/);
  }
});

test("unchanged baseline logo remains available to a release", () => {
  const pkg = baselinePackage();
  const entry = seed.entries[0];
  const revision = revisionRow(entry, "publish");
  const sha256 = "a".repeat(64);
  const path = "/plugin-icons/fixture.webp";
  const logo = { path, sourceUrl: "https://example.com/logo", sourceLabel: "来源", basis: "依据", checkedAt: "2026-11-15" };
  pkg.assets[path] = { sha256, path, contentType: "image/webp", bytesBase64: "AA==", width: 1, height: 1 };
  const logoRevision = { ...revision, icon: { kind: "logo" as const, sha256, ...logo } };
  const projected = projectRelease({ baseline: pkg, revisions: [logoRevision], groupRevisions: [], reviewRows: [], candidateIdentities: {}, logoAssets: {}, observation: pkg.observation.snapshot, generatedAt: pkg.generatedAt });
  assert.ok(!projected.blockers.some((item) => item.path === `plugin.${entry.id}.icon`));
  assert.equal(projected.manifest.authorLogos[entry.id]?.sourceUrl, logo.sourceUrl);
});

test("database: simplified edit preserves hidden data through frozen export", { skip: !testDb }, async () => {
  const { editorSnapshot, editorPayload } = await import("../../src/components/admin/plugin-editor-payload");
  const { getPlugin } = await import("../../src/server/catalog/store");
  process.env.DATABASE_URL = testDb!;
  process.env.CATALOG_EDIT_MODE = "db";
  const db = await guardedDatabase();
  try {
    const release = (await db.select().from(catalogRelease)).find((row) => row.baselineReleaseId === null)!;
    const entry = seed.entries.find((item) => release.inputPackage.icons.authorLogos[item.id])!;
    assert.ok(entry, "测试基线必须含有 Logo 插件");
    const actor: AdminIdentity = {
      id: "00000000-0000-4000-8000-000000000010", username: "test-admin", name: "测试管理员", role: "admin",
      sessionId: "s", sessionCreatedAt: new Date(), sessionExpiresAt: new Date(Date.now() + 3600_000),
      absoluteExpiresAt: new Date(Date.now() + 3600_000), idleExpiresAt: new Date(Date.now() + 3600_000),
    };
    await assert.rejects(pluginAction(entry.id, { action: "unpublish", version: 7, reason: "隔离测试" }, actor),
      (error: { code?: string }) => error.code === "REVISION_CONFLICT");
    const first = await savePluginDraft(entry.id, { version: 0, fields: { featured: "临时标记", install: { command: "test-install", environment: "test" } }, status: "editing" }, actor);
    await assert.rejects(savePluginDraft(entry.id, { version: first.version, fields: { name: "" } }, actor),
      (error: { code?: string; detail?: unknown }) => error.code === "VALIDATION_FAILED" && Array.isArray(error.detail));
    const plugin = await getPlugin(entry.id);
    assert.equal(plugin?.active?.version, first.version);
    const current = plugin!.active!;
    const currentIcon = current.icon as import("../../src/components/admin/plugin-editor-payload").EditorSnapshot["icon"];
    assert.equal(currentIcon?.kind, "logo");
    const saved = editorSnapshot(current.fields, current.mapping, currentIcon);
    const next = { ...saved, fields: { ...saved.fields, name: "编辑后的名称", featured: "", install: { command: "", environment: "" }, aliases: "" } };
    const ready = await savePluginDraft(entry.id, { version: first.version, ...editorPayload(next, saved), status: "ready" }, actor);
    const persisted = (await getPlugin(entry.id))!.active!;
    assert.equal(persisted.fields.name, "编辑后的名称");
    assert.equal(persisted.fields.featured, undefined);
    assert.equal(persisted.fields.install, undefined);
    assert.deepEqual(persisted.fields.aliases, []);
    assert.deepEqual(persisted.mapping, entry.mapping);
    assert.deepEqual(persisted.icon, current.icon);
    const exported = await exportRelease({ baselineReleaseId: release.id, pluginRevisions: [{ id: ready.id, version: ready.version }], groupRevisions: [], commit: release.sourceCommit, note: "隔离测试" }, actor, "test-simplified-edit");
    await assert.rejects(pluginAction(entry.id, { action: "unpublish", version: ready.version, reason: "隔离测试" }, actor),
      (error: { code?: string }) => error.code === "REVISION_FROZEN");
    const frozen = (await db.select().from(catalogRelease)).find((row) => row.id === exported.releaseId)!;
    const result = (frozen.inputPackage.editorial as Editorial[]).find((item) => item.id === entry.id)!;
    assert.equal(result.name, "编辑后的名称");
    assert.equal(result.featured, undefined);
    assert.equal(result.install, undefined);
    assert.deepEqual(result.aliases, []);
    assert.deepEqual(result.mapping, entry.mapping);
    assert.ok(frozen.inputPackage.icons.authorLogos[entry.id]);
  } finally {
    await closeCatalogDatabase();
  }
});


test("release edits preserve collection dates despite a later review and source check", () => {
  const pkg = baselinePackage();
  const entry = { ...seed.entries[0], addedAt: "2026-10-01" };
  pkg.editorial = pkg.editorial.map(value => (value as Editorial).id === entry.id ? entry : value);
  const revision = revisionRow(entry, "publish");
  revision.fields = { ...revision.fields, sourceCheckedAt: "2026-11-16", addedAt: "2026-11-16" };
  const projection = projectRelease({
    baseline: pkg, revisions: [revision], groupRevisions: [], reviewRows: [], candidateIdentities: {},
    logoAssets: {}, observation: pkg.observation.snapshot, generatedAt: "2026-11-16T12:00:00Z",
  });
  assert.equal(projection.blockers.length, 0);
  assert.equal(projection.catalog?.plugins.find(plugin => plugin.id === entry.id)?.addedAt, "2026-10-01");
});

test("first database publication uses frozen Shanghai day and ignores draft dates", () => {
  const pkg = baselinePackage();
  const entry = seed.entries[0];
  pkg.editorial = pkg.editorial.filter(value => (value as Editorial).id !== entry.id);
  const revision = { ...revisionRow(entry, "publish"), sourceCandidateId: entry.candidateId };
  revision.fields = { ...revision.fields, addedAt: "2099-01-01" };
  const input = {
    baseline: pkg, revisions: [revision], groupRevisions: [], reviewRows: [], candidateIdentities: {},
    logoAssets: {}, observation: pkg.observation.snapshot, generatedAt: "2026-11-16T16:00:00Z",
  };
  const first = projectRelease(input);
  assert.equal(first.blockers.length, 0, JSON.stringify(first.blockers));
  assert.equal(first.catalog?.plugins.find(plugin => plugin.id === entry.id)?.addedAt, "2026-11-17");
  const second = projectRelease({ ...input, baseline: { ...pkg, editorial: first.editorial, reviews: first.reviews }, generatedAt: "2026-12-01T00:00:00Z" });
  assert.equal(second.blockers.length, 0, JSON.stringify(second.blockers));
  assert.equal(second.catalog?.plugins.find(plugin => plugin.id === entry.id)?.addedAt, "2026-11-17");
});

test("a migrated source uses its new approval while retaining the permanent plugin ID", () => {
  const baseline = baselinePackage();
  const entry = structuredClone(seed.entries.find(row => row.publicationStatus === "published")!);
  const candidateId = "migration-reviewed-candidate";
  entry.candidateId = candidateId;
  entry.mapping = { ...entry.mapping, repoId: 987654321, repositoryUrl: "https://github.com/example/migrated" };
  delete entry.sourceDocUrl;
  const revision = { ...revisionRow(entry, "publish"), sourceCandidateId: candidateId };
  const result = projectRelease({ baseline, revisions: [revision], groupRevisions: [],
    reviewRows: [{ candidateId, version: 1, status: "approved", targetPluginId: entry.id, sourceMapping: entry.mapping, reason: "Reviewed source migration" }],
    candidateIdentities: {}, logoAssets: {}, observation: baseline.observation.snapshot, generatedAt: baseline.generatedAt });
  assert.deepEqual(result.blockers, []);
  assert.equal(result.reviews.find(row => row.pluginId === entry.id)?.candidateId, candidateId);
});

test("rejected review allows empty reason in schema and projection while other decisions require reason", () => {
  const pkg = baselinePackage();
  const identity = { repositoryUrl: "https://github.com/example/no-reason-reject", repoId: 43, subpath: "" };
  const rejected = reviewSchema.parse({
    candidateId: "candidate-no-reason",
    identity,
    status: "rejected",
    reason: "",
    reviewedAt: "2026-11-18",
    pluginId: null,
    npmPackage: null,
  });
  assert.equal(rejected.reason, "");
  assert.throws(() => reviewSchema.parse({
    candidateId: "candidate-no-reason",
    identity,
    status: "needs-info",
    reason: "",
    reviewedAt: "2026-11-18",
    pluginId: null,
    npmPackage: null,
  }));
  const projection = projectRelease({
    baseline: pkg,
    revisions: [],
    groupRevisions: [],
    reviewRows: [{ candidateId: rejected.candidateId, version: 1, status: "rejected", targetPluginId: null, sourceMapping: null, reason: "" }],
    candidateIdentities: { [rejected.candidateId]: identity },
    logoAssets: {},
    observation: pkg.observation.snapshot,
    generatedAt: pkg.generatedAt,
  });
  assert.deepEqual(projection.blockers, []);
  assert.equal(projection.reviews.find(row => row.candidateId === rejected.candidateId)?.reason, "");
});

test("normalizeBulkRejectItems deduplicates, sorts deterministically, and rejects version conflicts", () => {
  assert.deepEqual(
    normalizeBulkRejectItems({
      action: "reject",
      items: [
        { candidateId: "candidate-b", version: 2 },
        { candidateId: "candidate-a", version: 1 },
        { candidateId: "candidate-b", version: 2 },
      ],
    }),
    [
      { candidateId: "candidate-a", version: 1 },
      { candidateId: "candidate-b", version: 2 },
    ],
  );
  assert.throws(() => normalizeBulkRejectItems({
    action: "reject",
    items: [
      { candidateId: "candidate-a", version: 1 },
      { candidateId: "candidate-a", version: 2 },
    ],
  }), (error: { code?: string }) => error.code === "VALIDATION_FAILED");
});
