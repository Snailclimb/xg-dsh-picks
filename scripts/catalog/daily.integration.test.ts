import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { runDaily } from "./daily";
import { catalogDatabase, closeCatalogDatabase } from "../../src/server/catalog/db";
import { catalogCandidate, catalogDiscoveryState, catalogObservation, catalogRelease, catalogReleaseState, catalogReview, type ReleaseInputPackage } from "../../src/server/catalog/schema";
import config from "../data/config.json";
import { configSchema } from "../data/schema";
import { createDailyHttp, readCollectionState, writeCollectionState } from "./collection-runtime";
import { getCandidate, listCandidates } from "../../src/server/catalog/store";

const raw = process.env.CATALOG_DAILY_TEST_DATABASE_URL;
test("runDaily persists cooldown/cursor atomically and resumes without publishing", { skip: !raw }, async () => {
  const url = new URL(raw!);
  assert.ok(["postgres:", "postgresql:"].includes(url.protocol));
  assert.equal(url.hostname, "127.0.0.1");
  assert.ok(url.port, "Use the explicit port of an isolated PostgreSQL instance");
  assert.equal(url.pathname, "/dsh_catalog_daily_test");
  assert.equal(url.search + url.hash, "");
  process.env.DATABASE_URL = raw;
  process.env.CATALOG_EDIT_MODE = "db";
  const folder = await mkdtemp(join(tmpdir(), "dsh-daily-test-"));
  const reportDir = process.env.DSH_DATA_REPORT_DIR;
  process.env.DSH_DATA_REPORT_DIR = folder;
  try {
    const db = catalogDatabase();
    const identity = await db.execute(sql`select current_database() as name`);
    assert.equal(identity.rows[0].name, "dsh_catalog_daily_test");
    await migrate(db, { migrationsFolder: "drizzle" });
    // Require an empty disposable database; never reset an existing fixture or preview.
    assert.equal((await db.select().from(catalogRelease)).length, 0);
    const snapshot = { schemaVersion: 1 as const, repositories: {}, plugins: {} };
    const pkg: ReleaseInputPackage = {
      schemaVersion: 1, baselineReleaseId: null, generatedAt: new Date().toISOString(),
      sourceCommit: "a".repeat(40), editorial: [], reviews: [], groups: [],
      icons: { authorLogos: {}, iconByPlugin: {} }, assets: {},
      observation: { id: "00000000-0000-4000-8000-000000000000", snapshot },
      selected: { pluginRevisionIds: [], groupRevisionIds: [] }, affectedPluginIds: [], dataFingerprint: "a".repeat(64),
    };
    await db.insert(catalogRelease).values({ id: "daily-test", sourceCommit: pkg.sourceCommit, dataFingerprint: pkg.dataFingerprint, inputPackage: pkg });
    await db.insert(catalogReleaseState).values({ id: true, activeReleaseId: "daily-test" });
    const key = "github:topic:dsh-plugin";
    await db.insert(catalogDiscoveryState).values({ id: true, cursor: { [key]: { cursor: 40, lastCompletedAt: null } } });
    const fixture = join(folder, "responses.json");
    await writeFile(fixture, JSON.stringify({
      "/search/repositories": { status: 429, headers: { "retry-after": "60" } },
      "/-/v1/search": { status: 429, headers: { "retry-after": "60" } },
    }));
    const metricsOnly = await runDaily({ fixtures: fixture, discoverCandidates: false });
    assert.equal(metricsOnly.requests, 0);
    assert.equal(metricsOnly.newCandidates, 0);
    assert.equal((await db.select().from(catalogCandidate)).length, 0);
    const [unchanged] = await db.select().from(catalogDiscoveryState);
    assert.equal(readCollectionState(unchanged.cursor).queries[key].cursor, 40);
    const first = await runDaily({ fixtures: fixture });
    assert.equal(first.requests, 2);
    let [row] = await db.select().from(catalogDiscoveryState);
    let state = readCollectionState(row.cursor);
    assert.equal(state.queries[key].cursor, 40);
    assert.ok(state.cooldowns["github-search"]! > Date.now());
    assert.ok(state.cooldowns["npm-registry"]! > Date.now());
    assert.equal(row.observationId, first.observationId);
    // Close the connection too: the next run must recover from PostgreSQL, not in-memory state.
    await closeCatalogDatabase();
    const second = await runDaily({ fixtures: fixture });
    assert.equal(second.requests, 0);
    const nextDb = catalogDatabase();
    [row] = await nextDb.select().from(catalogDiscoveryState);
    state = readCollectionState(row.cursor);
    await nextDb.update(catalogDiscoveryState).set({ cursor: writeCollectionState(state.queries, state, Date.now() + 61_000) });
    await writeFile(fixture, JSON.stringify({
      "/search/repositories": { body: { total_count: 0, incomplete_results: false, items: [] } },
      "/-/v1/search": { body: { total: 1, objects: [{ package: { name: "daily-fixture-plugin" } }] } },
      "/daily-fixture-plugin": { body: { "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { name: "daily-fixture-plugin", repository: "https://github.com/example/daily-fixture-plugin" } } } },
      "/repos/example/daily-fixture-plugin": { body: { id: 123, html_url: "https://github.com/example/daily-fixture-plugin", stargazers_count: 50, archived: false } },
    }));
    await runDaily({ fixtures: fixture });
    [row] = await nextDb.select().from(catalogDiscoveryState);
    state = readCollectionState(row.cursor);
    assert.equal(state.queries[key].cursor, 0);
    assert.ok(state.queries[key].lastCompletedAt);
    assert.deepEqual(state.cooldowns, {});
    assert.equal((await nextDb.select().from(catalogCandidate)).length, 1);
    const [storedCandidate] = await nextDb.select({ id: catalogCandidate.candidateId }).from(catalogCandidate);
    const review = { candidateId: storedCandidate.id, actorType: "system" };
    await nextDb.transaction(async tx => {
      await tx.insert(catalogReview).values([
        { ...review, version: 2, status: "needs-info", reason: "需要补充证据" },
        { ...review, version: 1, status: "pending", reason: "等待审核" },
      ]);
      await tx.update(catalogCandidate).set({ version: 2, status: "needs-info" })
        .where(eq(catalogCandidate.candidateId, storedCandidate.id));
    });
    const [candidate] = (await listCandidates({})).items;
    assert.equal(candidate.latest?.version, 2);
    assert.equal(candidate.repositoryMetrics?.stars, 50);
    assert.equal((await getCandidate(candidate.candidateId))?.repositoryMetrics?.observedAt, candidate.repositoryMetrics?.observedAt);
    assert.equal((await nextDb.select().from(catalogObservation)).length, 4);
    assert.equal((await nextDb.select().from(catalogReleaseState))[0].activeReleaseId, "daily-test");

    // Stop immediately after an actual 429, before the end-of-run observation transaction.
    const [prior] = await nextDb.select().from(catalogDiscoveryState);
    const saved = readCollectionState(prior.cursor);
    const http = createDailyHttp(configSchema.parse(config), undefined,
      async () => new Response(null, { status: 429, headers: { "retry-after": "120" } }), saved, nextDb);
    await assert.rejects(http.json(new URL("https://api.npmjs.org/downloads/range/last-month/example")), { code: "RATE_LIMIT_DEFERRED" });
    await closeCatalogDatabase();
    const [checkpoint] = await catalogDatabase().select().from(catalogDiscoveryState);
    const restored = readCollectionState(checkpoint.cursor);
    assert.deepEqual(restored.queries, saved.queries);
    assert.equal(checkpoint.observationId, prior.observationId);
    assert.equal(restored.cooldowns["npm-downloads"], http.cooldowns["npm-downloads"]);
    assert.equal(restored.npmDownloads.consecutive429, 1);
  } finally {
    await closeCatalogDatabase();
    if (reportDir === undefined) delete process.env.DSH_DATA_REPORT_DIR;
    else process.env.DSH_DATA_REPORT_DIR = reportDir;
    await rm(folder, { recursive: true, force: true });
  }
});
