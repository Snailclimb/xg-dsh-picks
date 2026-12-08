import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import editorial from "../../content/plugins/editorial.json";
import reviews from "../../data/candidates/reviews.json";
import { catalogDatabase, catalogPool, closeCatalogDatabase } from "../../src/server/catalog/db";
import {
  catalogCandidate, catalogObservation, catalogPlugin, catalogPluginRevision, catalogRelease, catalogReleaseState,
  type ReleaseInputPackage,
} from "../../src/server/catalog/schema";
import { checkEditorial } from "../data/catalog";
import { catalogSchema, type Observations } from "../data/schema";
import { repositorySample } from "../tasks/repository-test-fixture";
import { loopbackPort, readReleaseIdentity, startBuild, stopBuild } from "./state";

const rawDatabase = process.env.PUBLIC_METRICS_TEST_DATABASE_URL;
const buildDirectory = process.env.PUBLIC_METRICS_TEST_BUILD;

test("production public pages refresh only the bound release's repository metrics", {
  skip: !rawDatabase || !buildDirectory,
  timeout: 150_000,
}, async (t) => {
  const url = new URL(rawDatabase!);
  assert.ok(["postgres:", "postgresql:"].includes(url.protocol));
  assert.equal(url.hostname, "127.0.0.1");
  assert.ok(url.port && url.port !== "55432", "Use the explicit port of an isolated PostgreSQL instance");
  assert.equal(url.pathname, "/dsh_public_metrics_test");
  assert.equal(url.search + url.hash, "");
  process.env.DATABASE_URL = rawDatabase;
  const directory = resolve(buildDirectory!);
  const identity = await readReleaseIdentity(directory);
  const catalog = catalogSchema.parse(JSON.parse(await readFile(join(directory, "src/data/generated/catalog.json"), "utf8")));
  const approved = checkEditorial(editorial, reviews);
  const db = catalogDatabase();
  t.after(closeCatalogDatabase);
  assert.equal((await db.execute(sql`select current_database() as name`)).rows[0].name, "dsh_public_metrics_test");
  await migrate(db, { migrationsFolder: "drizzle" });
  assert.equal((await db.select().from(catalogRelease)).length, 0, "requires an empty disposable database");

  const featuredId = "featherhunter-dsh-prompt";
  const directorySearch = "/?q=dsh-prompt"; // An archived zero-star plugin may move off the first page.
  const sharedA = "zhu1090093659-dsh-ssh";
  const sharedB = "zhu1090093659-dsh-agents";
  const failedId = "vncn-tvx-dsh-zotero";
  const invalidId = "tencent-browserskill-dsh";
  const invalidCountId = "huaguoxingkong-dsh-prompt-rewriter";
  const unpublishedId = "fixture-unpublished-plugin";
  const alternateRepoId = 808080;
  const repositoryId = (id: string) => approved.entries.find((entry) => entry.id === id)!.mapping.repoId!;
  const published = (id: string) => catalog.plugins.find((entry) => entry.id === id)!;
  const snapshot: Observations = { schemaVersion: 1, repositories: {}, plugins: {} };
  const firstTime = new Date(Date.now() - 60_000).toISOString();
  function observe(repo: number, stars: number, when: string, archived = false) {
    const sample = repositorySample(repo);
    snapshot.repositories[repo] = { repository: {
      ...sample, fetchedAt: when, lastSuccessAt: when,
      value: { ...sample.value, stars, archived, repositoryPushedAt: when },
    } };
    return snapshot.repositories[repo].repository!;
  }
  observe(repositoryId(featuredId), 8441, firstTime);
  observe(repositoryId(sharedA), 8442, firstTime);
  assert.equal(repositoryId(sharedA), repositoryId(sharedB));
  const retained = observe(repositoryId(failedId), 8443, firstTime);
  observe(alternateRepoId, 8444, firstTime);
  const broken = observe(repositoryId(invalidId), 8445, firstTime);
  broken.value!.repoId = alternateRepoId;
  observe(repositoryId(invalidCountId), -1, firstTime);
  const pkg: ReleaseInputPackage = {
    ...identity, schemaVersion: 1, baselineReleaseId: null,
    editorial: [...approved.entries, { id: unpublishedId, publicationStatus: "unpublished", mapping: { repoId: alternateRepoId } }],
    reviews: approved.reviews, groups: [], icons: { authorLogos: {}, iconByPlugin: {} }, assets: {},
    observation: { id: "00000000-0000-4000-8000-000000000000", snapshot },
    selected: { pluginRevisionIds: [], groupRevisionIds: [] }, affectedPluginIds: [],
  };
  const otherId = "fixture-active-release";
  await db.insert(catalogRelease).values([
    { id: identity.releaseId, sourceCommit: identity.sourceCommit, dataFingerprint: identity.dataFingerprint, status: "succeeded", inputPackage: pkg },
    { id: otherId, sourceCommit: identity.sourceCommit, dataFingerprint: identity.dataFingerprint, status: "succeeded", inputPackage: {
      ...pkg, editorial: [{ id: featuredId, publicationStatus: "published", mapping: { repoId: alternateRepoId } }],
    } },
  ]);
  await db.insert(catalogReleaseState).values({ id: true, activeReleaseId: otherId });
  await db.insert(catalogPlugin).values({ id: featuredId });
  await db.insert(catalogPluginRevision).values({
    pluginId: featuredId, fields: { name: "Fixture draft name", requirements: "Fixture draft requirements" },
    mapping: { repoId: alternateRepoId, repositoryUrl: "https://github.com/example/unreviewed" },
  });
  await db.insert(catalogCandidate).values({
    candidateId: unpublishedId, identity: { repoId: alternateRepoId, repositoryUrl: "https://github.com/example/unpublished", subpath: "" },
  });
  async function commitSnapshot(runId: string) {
    await db.transaction((tx) => tx.insert(catalogObservation).values({
      runId, snapshot, capturedAt: new Date(), fingerprint: identity.dataFingerprint,
    }));
  }
  await commitSnapshot("metrics-fixture-first");

  async function start(enabled: boolean) {
    const port = await loopbackPort();
    const process = await startBuild({ directory, port, env: {
      PUBLIC_REPOSITORY_METRICS_ENABLED: enabled ? "1" : "0",
      DATABASE_URL: rawDatabase,
      BETTER_AUTH_SECRET: "isolated-public-metrics-test-auth-secret",
    } });
    t.after(() => stopBuild(process, port));
    const get = (path: string, headers?: HeadersInit) => fetch(`http://127.0.0.1:${port}${path}`, {
      headers, signal: AbortSignal.timeout(4_000),
    });
    for (let attempt = 0; attempt < 30; attempt++) {
      const ready = await get("/api/release-identity").catch(() => null);
      if (ready?.ok) {
        assert.deepEqual(await ready.json(), identity);
        return get;
      }
      await delay(100);
    }
    assert.fail("production process did not start");
  }
  type Get = Awaited<ReturnType<typeof start>>;
  async function detail(get: Get, id: string) {
    const result = await get("/plugins/" + id);
    assert.equal(result.status, 200);
    const html = await result.text();
    const metrics = html.match(/<div class="metrics-content">([\s\S]*?)<\/details><\/div>/);
    assert.ok(metrics);
    return { html, metrics: metrics[1] };
  }
  function stars(metrics: string, expected: number) {
    assert.ok(metrics.includes("<span>仓库 Star</span></dt><dd><strong>" + expected.toLocaleString("zh-CN") + "</strong>"), metrics);
  }
  function checkPublicLabels(metrics: string) {
    // Ignore tooltip attributes when checking visible metric labels.
    assert.doesNotMatch(metrics.replace(/<[^>]+>/g, ""), /仓库状态|确认时间/);
  }
  function homeStars(html: string, expected: number) {
    const card = html.match(/<article[^>]*data-plugin="featherhunter-dsh-prompt"[\s\S]*?<\/article>/);
    const metric = card?.[0].match(/<span>Star[\s\S]*?<\/span>/)?.[0].replaceAll(/<!--.*?-->/g, "");
    assert.equal(metric, `<span>Star <strong>${expected.toLocaleString("zh-CN")}</strong></span>`);
  }

  const get = await start(true);
  const first = await detail(get, featuredId);
  stars(first.metrics, 8441);
  checkPublicLabels(first.metrics);
  assert.ok(first.html.includes(published(featuredId).name));
  assert.ok(first.html.includes(published(featuredId).requirements));
  assert.doesNotMatch(first.html, /Fixture draft|example\/unreviewed|scheduler-fixture|8444/);
  assert.equal((await get("/plugins/" + unpublishedId)).status, 404);
  for (const id of [invalidId, invalidCountId]) {
    stars((await detail(get, id)).metrics, published(id).metrics.github!.stars);
  }
  assert.equal((await (await get("/api/preview-version")).json()).version, identity.dataFingerprint);
  assert.equal((await get("/api/plugins/" + featuredId + "/community")).status, 200);
  assert.equal((await get("/api/account/session")).status, 200);
  const homeRsc = await get("/", { RSC: "1" });
  assert.equal(homeRsc.status, 200);
  assert.match(homeRsc.headers.get("content-type") ?? "", /^text\/x-component/);
  const payload = await homeRsc.text();
  assert.match(payload, /"aliases":/);
  assert.match(payload, /"downloads":/);
  assert.match(payload, /"archived":false/);
  assert.doesNotMatch(payload, /"(?:requirements|limitations|install|sourceCheckedAt|sourceDocUrl|openIssuesAndPullRequests|forks|openIssues|countsCheckedAt)":/);

  const committedAt = Date.now();
  const secondTime = new Date(committedAt).toISOString();
  observe(repositoryId(featuredId), 0, secondTime, true);
  const shared = snapshot.repositories[repositoryId(sharedA)].repository!;
  shared.status = "not-modified";
  shared.fetchedAt = shared.lastSuccessAt = secondTime;
  retained.status = "error";
  retained.errorCode = "HTTP_404";
  retained.fetchedAt = secondTime;
  await commitSnapshot("metrics-fixture-partial");

  let updated = await detail(get, featuredId);
  while (!updated.metrics.includes(secondTime) && Date.now() - committedAt < 58_000) {
    await delay(1_000);
    updated = await detail(get, featuredId);
  }
  assert.ok(Date.now() - committedAt < 60_000 && updated.metrics.includes(secondTime));
  stars(updated.metrics, 0);
  assert.match(updated.metrics, /已归档/);
  for (const id of [sharedA, sharedB]) {
    const { metrics } = await detail(get, id);
    stars(metrics, 8442);
    assert.ok(metrics.includes(secondTime) && metrics.includes(firstTime));
  }
  const failed = await detail(get, failedId);
  stars(failed.metrics, 8443);
  assert.ok(failed.metrics.includes(firstTime) && !failed.metrics.includes(secondTime));
  const home = await get(directorySearch);
  assert.match(home.headers.get("cache-control") ?? "", /no-store/);
  homeStars(await home.text(), 0);
  t.diagnostic("Homepage and detail reflected the committed observation in " + (Date.now() - committedAt) + " ms");

  // A newer row with an older confirmation must not undo the accepted zero.
  observe(repositoryId(featuredId), 8446, firstTime);
  const refreshedAt = new Date().toISOString();
  observe(repositoryId(sharedA), 8447, refreshedAt);
  await commitSnapshot("metrics-fixture-stale");
  await delay(30_200);
  const refreshDeadline = Date.now() + 5_000;
  let refreshed = await detail(get, sharedA);
  while (!refreshed.metrics.includes(refreshedAt) && Date.now() < refreshDeadline) {
    await delay(100);
    refreshed = await detail(get, sharedA);
  }
  stars(refreshed.metrics, 8447);
  stars((await detail(get, featuredId)).metrics, 0);

  const file = await start(false);
  const frozenMetrics = (await detail(file, featuredId)).metrics;
  stars(frozenMetrics, published(featuredId).metrics.github!.stars);
  function npmRows(metrics: string) {
    return [...metrics.matchAll(/<span>(npm 包|近 30 天下载)<\/span><\/dt><dd>([\s\S]*?)<\/dd>/g)]
      .map(([, label, value]) => [label, value]);
  }
  const frozenNpm = npmRows(frozenMetrics);
  assert.deepEqual(frozenNpm.map(([label]) => label), ["近 30 天下载", "npm 包"]);
  assert.deepEqual(frozenNpm, npmRows(updated.metrics));
  const cold = await start(true);
  await delay(30_200);
  const locker = await (await catalogPool()).connect();
  try {
    await locker.query("begin");
    await locker.query("lock table catalog_observations in access exclusive mode");
    const started = performance.now();
    const [firstWarm, secondWarm, warmHome] = await Promise.all([
      detail(get, featuredId), detail(get, sharedA), get(directorySearch).then((response) => response.text()),
    ]);
    const warmElapsed = Math.round(performance.now() - started);
    stars(firstWarm.metrics, 0);
    stars(secondWarm.metrics, 8447);
    homeStars(warmHome, 0);
    assert.ok(warmElapsed < 700, `warm pages waited ${warmElapsed} ms for the blocked refresh`);
    const { rows: [{ waiting }] } = await locker.query<{ waiting: number }>(`
      select count(*)::int as waiting from pg_locks
      where relation = 'catalog_observations'::regclass and mode = 'AccessShareLock' and not granted
    `);
    assert.equal(waiting, 1, "warm requests share one background database read");
    const coldStarted = performance.now();
    stars((await detail(cold, featuredId)).metrics, published(featuredId).metrics.github!.stars);
    const coldElapsed = Math.round(performance.now() - coldStarted);
    assert.ok(coldElapsed >= 700, "cold page waited for the bounded database read");
    t.diagnostic(`Blocked database: concurrent warm pages completed in ${warmElapsed} ms, cold page in ${coldElapsed} ms`);
  } finally {
    try {
      await locker.query("rollback");
    } finally {
      locker.release();
    }
  }
  const recoveredAt = new Date().toISOString();
  observe(repositoryId(featuredId), 29, recoveredAt);
  await commitSnapshot("metrics-fixture-recovery");
  await delay(5_100);
  let recovered = await detail(get, featuredId);
  stars(recovered.metrics, 0);
  const recoveryDeadline = Date.now() + 5_000;
  while (!recovered.metrics.includes(recoveredAt) && Date.now() < recoveryDeadline) {
    await delay(100);
    recovered = await detail(get, featuredId);
  }
  stars(recovered.metrics, 29);
  assert.ok(recovered.metrics.includes(recoveredAt));
  checkPublicLabels(recovered.metrics);
  t.diagnostic("Database timeout kept warm and cold pages available, and the warm process recovered on retry");
});
