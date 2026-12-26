import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import editorial from "../../content/plugins/editorial.json";
import approval from "../../data/candidates/reviews.json";
import defaults from "./config.json";
import { addCandidate, checkQueue, discover, importSubmission } from "./candidates";
import { checkEditorial, checkObservations, compileCatalog, publishCatalog } from "./catalog";
import { candidateMetricsIndex } from "./candidate-metrics";
import { HttpClient, initialDownloadPacing, sample } from "./http";
import { Report } from "./report";
import { reviewReport } from "./review-report";
import { configSchema, identityKey, mappedFiles, mapping, type Observations } from "./schema";
import { weeklyRising } from "../../src/lib/weekly-rising";
import { confirmNoStableRelease, downloadsUrl, githubUrl, parseDownloads, parseFile, parseCollectedNpm, parseNpm, parseNpmLatest } from "./sources";
import { collectDownloadTargets, missingBatchItem, refreshPublishedDownloads, synchronize, transientRetryAt, type DownloadTarget } from "./sync";
import { withLock } from "./storage";
import { findPlugins, initialFilters, readFilters, writeFilters } from "../../src/lib/filters";

const config = configSchema.parse(defaults);
const seed = checkEditorial(editorial, approval);
const example = structuredClone(seed.entries[0]);
const approved = structuredClone(seed.reviews[0]);
const repositoryId = example.mapping.repoId!;
const source = githubUrl("repositories", repositoryId);
const download = downloadsUrl(example.mapping.npm.name!);
const blank = (): Observations => ({ schemaVersion: 1, repositories: {}, plugins: {} });
const makeQueue = () => checkQueue({ schemaVersion: 1, items: [], queries: {} });
const updated = "2026-11-10T12:00:00Z";

function dailyCounts(start: string) {
  return Array.from({ length: 30 }, (_, i) => ({
    day: new Date(Date.parse(start) + i * 86_400_000).toISOString().slice(0, 10), downloads: 0,
  }));
}

const reply = (value: unknown, status = 200, headers?: HeadersInit) => new Response(JSON.stringify(value), { status, headers });
const transport = (fn: (url: URL, init?: RequestInit) => Response | Promise<Response>): typeof fetch =>
  async (input, init) => fn(new URL(String(input)), init);

function client(fn: Parameters<typeof transport>[0], overrides = {}, token?: string) {
  return new HttpClient(configSchema.parse({ ...config, ...overrides }), token, transport(fn), Date.now, async () => {});
}

test("conditional requests use ETag and Last-Modified; 304 confirms cached data only", async () => {
  const parse = (data: unknown) => Number(data);
  for (const [responseHeader, requestHeader, value] of [["etag", "if-none-match", '"version"'], ["last-modified", "if-modified-since", "Sat, 14 Nov 2026 01:00:00 GMT"]]) {
    const first = await sample(client(() => reply(0, 200, { [responseHeader]: value })), source, undefined, parse);
    const second = await sample(client((_url, init) => {
      assert.equal(new Headers(init?.headers).get(requestHeader), value);
      return new Response(null, { status: 304 });
    }), source, first, parse);
    assert.equal(second.status, "not-modified");
    assert.equal(second.value, 0);
    assert.ok(second.lastSuccessAt! >= first.lastSuccessAt!);
  }
  const missing = await sample(client(() => new Response(null, { status: 304 })), source, undefined, parse);
  assert.equal(missing.errorCode, "CACHE_MISS_304");
  assert.equal(missing.value, null);
});

test("server-side request timeout retries once the transport recovers", async () => {
  let attempts = 0;
  const collector = client(() => ++attempts === 1 ? reply({}, 408) : reply(7));
  const result = await sample(collector, source, undefined, Number);
  assert.equal(result.value, 7);
  assert.equal(attempts, 2);
  assert.equal(transientRetryAt(result), null);
});

test("404, malformed JSON and invalid parsed fields retain values and success timestamps", async () => {
  const parse = (data: unknown) => parseDownloads(data, example.mapping.npm.name!);
  const data = { package: example.mapping.npm.name, start: "2026-10-01", end: "2026-10-30", downloads: dailyCounts("2026-10-01") };
  const first = await sample(client(() => reply(data)), download, undefined, parse);
  assert.equal(first.value?.count, 0);
  assert.equal(first.value?.end, data.end);
  for (const [response, code] of [
    [() => reply({}, 404), "HTTP_404"],
    [() => new Response("not JSON"), "INVALID_RESPONSE"],
    [() => reply({ ...data, start: "2026-10-31" }), "INVALID_RESPONSE"],
  ] as const) {
    const result = await sample(client(response), download, first, parse);
    assert.equal(transientRetryAt(result), code === "INVALID_RESPONSE" ? Date.parse(result.fetchedAt) + 3_600_000 : null);
    assert.equal(result.errorCode, code);
    assert.equal(result.lastSuccessAt, first.lastSuccessAt);
    assert.deepEqual(result.value, first.value);
  }
});

test("429 respects cooldown and leaves unrelated source available; bounds count retries", async () => {
  let clock = Date.now();
  const calls: string[] = [];
  let githubCalls = 0;
  const collector = new HttpClient({ ...config, requestBudget: 3 }, undefined, transport((url) => {
    calls.push(url.hostname);
    return url.hostname === "api.github.com" && githubCalls++ === 0
      ? reply({}, 429, { "retry-after": "60" }) : reply({ value: true });
  }), () => clock, async (delay) => { clock += delay; });
  await assert.rejects(collector.json(source), { code: "RATE_LIMIT_DEFERRED" });
  await assert.rejects(collector.json(source), { code: "RATE_LIMIT_DEFERRED" });
  await collector.json(download);
  assert.deepEqual(calls, ["api.github.com", "api.npmjs.org"]);
  clock += 60001;
  await collector.json(source);
  await assert.rejects(collector.json(download), { code: "BUDGET" });
  assert.equal(collector.total, 3);
});

test("repeated short throttles are deferred after the final HTTP retry", async () => {
  let now = Date.now();
  const collector = new HttpClient(config, undefined, transport(() => reply({}, 429, { "retry-after": "1" })),
    () => now, async delay => { now += delay; });
  await assert.rejects(collector.json(download), { code: "RATE_LIMIT_DEFERRED" });
  assert.equal(collector.total, 4);
  assert.equal(collector.responses429["npm-downloads"], 4);
  assert.equal(collector.cooldowns["npm-downloads"], now + 1000);
});

test("download spacing leaves GitHub available and rechecks the time budget after host sleep", async () => {
  let now = 0;
  const calls: number[] = [];
  let suspensionMs = 0;
  const collector = new HttpClient(config, undefined, transport(() => {
    calls.push(now);
    return reply({});
  }), () => now, async delay => { now += delay + suspensionMs; }, {}, initialDownloadPacing);
  await collector.json(download);
  await collector.json(source);
  await collector.json(download);
  assert.deepEqual(calls, [0, 0, 1000]);
  suspensionMs = 18 * 60_000;
  await assert.rejects(collector.json(download), { code: "BUDGET" });
  assert.equal(collector.total, 3);
});

test("npm download backoff respects Retry-After, caps local waits and recovers only on download success", async () => {
  let now = 100_000;
  let status = 429;
  let retryAfter: string | undefined;
  const collector = new HttpClient({ ...config, timeBudgetMs: 24 * 3600_000 }, undefined, transport(url => {
    if (url.hostname !== "api.npmjs.org") return reply({});
    return new Response(status === 304 ? null : "{}", { status, headers: retryAfter ? { "retry-after": retryAfter } : {} });
  }), () => now, async delay => { now += delay; }, {}, initialDownloadPacing);
  const pacing = collector.npmDownloads!;
  for (const [i, seconds] of [60, 120, 240, 480, 900, 1800].entries()) {
    retryAfter = i === 5 ? "1800" : undefined;
    await assert.rejects(collector.json(download), { code: "RATE_LIMIT_DEFERRED" });
    const until = collector.cooldowns["npm-downloads"]!;
    assert.equal(until, now + seconds * 1000);
    await collector.json(source);
    await collector.json(new URL("https://registry.npmjs.org/example"));
    await assert.rejects(collector.json(download), { code: "RATE_LIMIT_DEFERRED" });
    assert.equal(pacing.consecutive429, i + 1);
    assert.equal(collector.responses429["npm-downloads"], i + 1);
    now = until;
  }
  status = 404;
  await assert.rejects(collector.json(download), { code: "HTTP_404" });
  assert.equal(pacing.consecutive429, 6);
  status = 304;
  await collector.json(download);
  assert.equal(pacing.consecutive429, 0);
  assert.equal(pacing.intervalMs, 16000);
  status = 200;
  for (let i = 0; i < 14; i++) await collector.json(download);
  assert.equal(pacing.intervalMs, 16000);
  await collector.json(source);
  assert.equal(pacing.recoverySuccesses, 15);
  await collector.json(download);
  assert.equal(pacing.intervalMs, 12000);
  assert.equal(pacing.recoverySuccesses, 0);
  for (let i = 0; i < 16 * 9; i++) await collector.json(download);
  assert.equal(pacing.intervalMs, 1000);
});

test("a failed download cooldown checkpoint aborts collection as an infrastructure error", async () => {
  const client = new HttpClient(config, undefined, transport(() => reply({}, 429)), undefined, undefined,
    {}, initialDownloadPacing, async () => { throw new Error("database unavailable"); });
  await assert.rejects(sample(client, download, undefined, data => data), /DOWNLOAD_COOLDOWN_SAVE_FAILED/);
  assert.equal(client.responses429["npm-downloads"], 1);
});

test("partial npm bulk data preserves old samples and retries only the missing package individually", async () => {
  const days = dailyCounts("2026-10-01");
  const payload = (name: string) => ({ package: name, start: days[0].day, end: days[29].day, downloads: days });
  const names = ["first", "missing", "constructor", "first"];
  const targets: DownloadTarget[] = names.map(name => ({
    name, report: new Report(), current: {
      identity: "1:", npmName: name, files: {}, downloads: {
        sourceUrl: downloadsUrl(name).href, fetchedAt: updated, lastSuccessAt: updated, status: "ok",
        etag: '"individual"', errorCode: null, value: parseDownloads(payload(name), name),
      },
    },
  }));
  const previous = structuredClone(targets[1].current.downloads);
  const calls: string[] = [];
  const collector = client((url, init) => {
    calls.push(decodeURIComponent(url.pathname.split("/").at(-1)!));
    const validators = new Headers(init?.headers).get("if-none-match");
    if (calls.length === 1) {
      assert.equal(validators, null);
      return reply({ first: payload("first"), missing: null, constructor: payload("other") }, 200, { etag: '"batch-only"' });
    }
    assert.equal(validators, '"individual"');
    return reply(payload("missing"));
  });
  await collectDownloadTargets(targets, collector, true, Date.now());
  assert.deepEqual(calls, ["first,missing,constructor"]);
  for (const i of [0, 3]) {
    assert.equal(targets[i].current.downloads?.status, "ok");
    assert.equal(targets[i].current.downloads?.etag, undefined);
    assert.equal(targets[i].current.downloads?.sourceUrl, downloadsUrl("first").href);
  }
  assert.equal(targets[1].report.rows[0].status, "deferred");
  assert.equal(targets[1].current.downloads?.errorCode, missingBatchItem);
  assert.deepEqual(targets[1].current.downloads?.value, previous?.value);
  assert.equal(targets[1].current.downloads?.lastSuccessAt, previous?.lastSuccessAt);
  assert.equal(targets[2].current.downloadsConflict, true);
  await collectDownloadTargets(targets, collector, true, Date.now());
  assert.deepEqual(calls, ["first,missing,constructor", "missing"]);
  assert.equal(targets[1].current.downloads?.status, "ok");
});

test("timeouts and server errors retry at most three times; permission errors do not retry", async () => {
  const timeout = client(async (_url, options) => new Promise((_, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout did not fire")), 250);
    options?.signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new Error("timeout"));
    }, { once: true });
  }), { timeoutMs: 100 });
  await assert.rejects(timeout.json(source), { code: "TIMEOUT" });
  assert.equal(timeout.total, 4);
  const upstream = client(() => reply({}, 500));
  await assert.rejects(upstream.json(source), { code: "UPSTREAM" });
  assert.equal(upstream.total, 4);
  const denied = client(() => reply({}, 403));
  await assert.rejects(denied.json(source), { code: "HTTP_403" });
  assert.equal(denied.total, 1);
});

test("source URL and credential guards reject unsafe hops", async () => {
  const guarded = client((url, init) => {
    assert.equal(init?.redirect, "manual");
    assert.equal(new Headers(init?.headers).get("authorization"), url.hostname === "api.github.com" ? "Bearer fixture-token" : null);
    if (url.hostname === "api.github.com") return new Response(null, { status: 301, headers: { location: "https://raw.githubusercontent.com/ignored" } });
    return reply({});
  }, {}, "fixture-token");
  await assert.rejects(guarded.json(source), { code: "UNSAFE_REDIRECT" });
  await assert.rejects(guarded.json(new URL("https://localhost/resource")), { code: "UNSAFE_URL" });
  await guarded.json(download);
  assert.equal(guarded.total, 2);
});

test("discovery deduplicates by repository and path and preserves rejection", () => {
  const queue = makeQueue();
  const repositoryUrl = example.mapping.repositoryUrl;
  const fields = { repositoryUrl, summary: "示例插件", evidence: "已提供作者仓库路径" };
  assert.equal(importSubmission(queue, [], fields), true);
  assert.equal(importSubmission(queue, [], fields), false);
  assert.equal(importSubmission(queue, [], { ...fields, subpath: "packages/sibling" }), true);
  assert.equal(importSubmission(queue, [], { ...fields, subpath: "packages/Sibling" }), true);
  assert.throws(() => importSubmission(queue, [], { ...fields, subpath: "../escape" }));
  const rejected = { ...approved, status: "rejected" as const, pluginId: null };
  assert.equal(importSubmission(queue, [rejected], fields), false);
  const discovery = {
    identity: { repositoryUrl: repositoryUrl.replace("FeatherHunter", "NewOwner"), repoId: repositoryId, subpath: "" },
    origins: [{ source: "github" as const, query: "topic:dsh-plugin", sourceUrl: source.href, discoveredAt: updated, npmPackage: null }],
    summary: "", topics: [], npmPackages: [],
  };
  assert.equal(addCandidate(queue, [approved], discovery), false);
  const reviewedChild = {
    ...approved,
    candidateId: queue.items[0].candidateId,
    identity: { ...approved.identity, subpath: "packages/Bundle" },
  };
  const frozenParent = structuredClone(queue.items[0]);
  assert.equal(importSubmission(queue, [reviewedChild], { ...fields, evidence: "新的索引命中" }), false);
  assert.deepEqual(queue.items[0], frozenParent);
  assert.equal(queue.items.length, 3);
});

test("a discovery budget resumes within the same page without losing candidates", async () => {
  const queue = makeQueue();
  const snapshot = blank();
  const inputs = ["first", "second", "third"].map((name, index) => ({
    id: index + 1, html_url: "https://github.com/author/" + name, description: name, stargazers_count: 50, archived: false,
  }));
  const reports = [];
  const small = { ...config, pageSize: 3, pagesPerQuery: 1, newCandidates: 2, githubQueries: ["topic:dsh-plugin"], npmQueries: ["dsh-plugin"] };
  for (let run = 0; run < 2; run++) {
    const report = new Report();
    await discover(queue, [], snapshot, client((url) => url.hostname === "api.github.com"
      ? reply({ total_count: 3, incomplete_results: false, items: inputs })
      : reply({ total: 0, objects: [] })), small, report, false);
    reports.push(report);
  }
  assert.equal(reports[0].discovery[0].cursor, 2);
  assert.equal(reports[0].discovery[0].reason, "CANDIDATE_BUDGET");
  assert.equal(queue.items.length, 3);
  assert.equal(queue.queries["github:topic:dsh-plugin"].cursor, 0);
});

test("npm discovery resumes from the absolute offset and completes without gaps", async () => {
  const queue = makeQueue();
  const snapshot = blank();
  const packages = ["first", "second", "third", "fourth", "fifth"];
  const offsets: number[] = [];
  const small = { ...config, pageSize: 3, pagesPerQuery: 1, newCandidates: 2, npmQueries: ["dsh-plugin"] };
  const collector = client((url) => {
    if (url.hostname === "api.github.com") {
      if (url.pathname.startsWith("/search/")) return reply({ total_count: 0, incomplete_results: false, items: [] });
      const name = url.pathname.split("/").at(-1)!;
      return reply({ id: packages.indexOf(name) + 1, html_url: "https://github.com/author/" + name, stargazers_count: 50, archived: false });
    }
    if (url.pathname === "/-/v1/search") {
      const offset = Number(url.searchParams.get("from"));
      const size = Number(url.searchParams.get("size"));
      offsets.push(offset);
      return reply({
        total: packages.length,
        objects: packages.slice(offset, offset + size).map((name) => ({ package: { name } })),
      });
    }
    const name = url.pathname.slice(1);
    return reply(registry(name, "https://github.com/author/" + name));
  });
  const query = "npm:dsh-plugin";
  const completedAt = new Date(updated);
  for (const expectedCursor of [2, 4, 0]) {
    const report = new Report();
    await discover(queue, [], snapshot, collector, small, report, false, completedAt);
    assert.equal(queue.queries[query].cursor, expectedCursor);
    assert.equal(queue.queries[query].lastCompletedAt, expectedCursor === 0 ? completedAt.toISOString() : null);
    const npm = report.discovery.find(({ source }) => source === "npm");
    assert.equal(npm?.truncated, expectedCursor !== 0);
  }
  assert.deepEqual(offsets, [0, 2, 4]);
  assert.deepEqual(queue.items.flatMap(({ npmPackages }) => npmPackages), packages);
});

test("GitHub and npm apply the same floor, reuse repository metrics and keep manual and historical entries", async () => {
  const queue = makeQueue();
  const snapshot = blank();
  assert.equal(importSubmission(queue, [], { repositoryUrl: "https://github.com/author/low" }, updated), true);
  const hits = [
    { id: 1, name: "low", stargazers_count: 49, archived: false },
    { id: 2, name: "exact", stargazers_count: 50, archived: false },
    { id: 3, name: "archived", stargazers_count: 500, archived: true },
    { id: 4, name: "zero", stargazers_count: 0, archived: false },
  ].map((hit) => ({ ...hit, html_url: "https://github.com/author/" + hit.name, description: hit.name, pushed_at: updated, license: { spdx_id: "MIT" } }));
  const small = { ...config, githubQueries: ["one"], npmQueries: ["one"], pagesPerQuery: 1 };
  const report = new Report();
  const githubCalls: string[] = [];
  await discover(queue, [], snapshot, client((url) => {
    if (url.hostname === "api.github.com") {
      githubCalls.push(url.pathname);
      return reply({ total_count: hits.length, incomplete_results: false, items: hits });
    }
    if (url.pathname === "/-/v1/search") {
      return reply({ total: 5, objects: ["low", "exact", "exact-child", "archived", "zero"].map((name) => ({ package: { name } })) });
    }
    const name = url.pathname.slice(1);
    const repository = name === "exact-child" ? { url: hits[1].html_url, directory: "packages/child" } : hits.find((hit) => hit.name === name)!.html_url;
    return reply(registry(name, repository));
  }), small, report, false, new Date(updated));

  assert.deepEqual(githubCalls, ["/search/repositories"]);
  assert.deepEqual(queue.items.map((row) => [row.identity.repositoryUrl, row.identity.subpath, row.origins.map(({ source }) => source)]), [
    [hits[0].html_url, "", ["submission"]],
    [hits[1].html_url, "", ["github", "npm"]],
    [hits[1].html_url, "packages/child", ["npm"]],
  ]);
  assert.deepEqual(report.discovery.map(({ skipped }) => skipped), [
    { BELOW_REPOSITORY_STAR_THRESHOLD: 2, REPOSITORY_ARCHIVED: 1 },
    { BELOW_REPOSITORY_STAR_THRESHOLD: 2, REPOSITORY_ARCHIVED: 1 },
  ]);
  const index = candidateMetricsIndex(checkObservations(JSON.parse(JSON.stringify(snapshot))));
  assert.equal(index.get(queue.items[1].identity)?.license, "MIT");
  assert.equal(index.get(queue.items[2].identity)?.observedAt, new Date(updated).toISOString());
  assert.equal(index.get({ repoId: 4, repositoryUrl: hits[3].html_url })?.stars, 0);
  assert.equal(index.get({ repoId: 99, repositoryUrl: hits[1].html_url }), null);
});

test("unknown Star count survives a checkpoint and a reordered GitHub result, without being treated as zero", async () => {
  let queue = makeQueue();
  const snapshot = blank();
  const missing = { id: 11, html_url: "https://github.com/author/missing", description: null, archived: false };
  const eligible = { id: 12, html_url: "https://github.com/author/eligible", description: null, stargazers_count: 1, archived: false };
  const small = { ...config, githubQueries: ["one"], npmQueries: [], pagesPerQuery: 1, minRepositoryStars: 0 };
  const first = new Report();
  await discover(queue, [], snapshot, client((url) => url.pathname === "/search/repositories"
    ? reply({ total_count: 1, incomplete_results: false, items: [missing] })
    : reply(missing)), small, first, true, new Date(updated));
  assert.equal(queue.items.length, 0);
  assert.equal(first.discovery[0].reason, "REPOSITORY_METRICS_MISSING");
  assert.equal(queue.queries["github:one"].cursor, 0);
  assert.equal(queue.queries["github:one"].lastCompletedAt, null);
  assert.equal(queue.queries["github:one"].pending?.identity.repoId, missing.id);

  queue = checkQueue(JSON.parse(JSON.stringify(queue)));
  await discover(queue, [], snapshot, client((url) => url.pathname === "/search/repositories"
    ? reply({ total_count: 1, incomplete_results: false, items: [eligible] })
    : reply({ ...missing, stargazers_count: 0 })), small, new Report(), true, new Date(updated));
  assert.deepEqual(queue.items.map((row) => row.identity.repoId), [missing.id, eligible.id]);
  assert.equal(queue.queries["github:one"].pending, undefined);
  assert.ok(queue.queries["github:one"].lastCompletedAt);
});

test("npm uses a recent successful sync observation and refreshes an expired one", async () => {
  const queue = makeQueue();
  const snapshot = blank();
  const names = ["fresh", "expired"];
  for (const [i, name] of names.entries()) {
    const id = i + 1;
    const lastSuccessAt = i ? "2026-10-01T12:00:00Z" : "2026-11-10T12:00:01Z";
    snapshot.repositories[id] = { repository: {
      sourceUrl: githubUrl("repositories", id).href, fetchedAt: lastSuccessAt, lastSuccessAt, status: "ok", errorCode: null,
      value: { repoId: id, canonicalRepositoryUrl: "https://github.com/author/" + name, owner: "author", stars: 50,
        archived: false, repositoryPushedAt: null, defaultBranch: "main", license: null },
    } };
  }
  const calls: string[] = [];
  const small = { ...config, githubQueries: [], npmQueries: ["one"], pagesPerQuery: 1 };
  await discover(queue, [], snapshot, client((url) => {
    if (url.hostname === "api.github.com") {
      calls.push(url.pathname);
      return reply({ id: 2, html_url: "https://github.com/author/expired", stargazers_count: 4, archived: false });
    }
    if (url.pathname === "/-/v1/search") return reply({ total: 2, objects: names.map((name) => ({ package: { name } })) });
    const name = url.pathname.slice(1);
    return reply(registry(name, "https://github.com/author/" + name));
  }), small, new Report(), false, new Date(updated));
  assert.deepEqual(calls, ["/repos/author/expired"]);
  assert.deepEqual(queue.items.flatMap((row) => row.npmPackages), ["fresh"]);
  assert.equal(snapshot.repositories[2].repository?.value?.stars, 50);
  assert.equal(candidateMetricsIndex(snapshot).get({ repoId: 2, repositoryUrl: null })?.stars, 4);
});

function registry(name = example.mapping.npm.name!, repository: string | { url: string; directory: string } = example.mapping.repositoryUrl) {
  return {
    name,
    "dist-tags": { latest: "2.0.0" },
    time: { "2.0.0": updated },
    versions: { "2.0.0": { name, version: "2.0.0", repository, dsh: { bundle: { patch: "./cordis.patch.yml" } } } },
  };
}

function syncFixture(readme: string, failDownloads = false, npmRepo?: string, releaseTag = "v2") {
  return client((url) => {
    const path = url.pathname;
    if (url.hostname === "registry.npmjs.org") return npmRepo === "not-found" ? reply({}, 404) : reply(registry(undefined, npmRepo));
    if (url.hostname === "api.npmjs.org") return failDownloads ? reply({}, 404) : reply({
      package: example.mapping.npm.name, start: "2026-10-10", end: "2026-11-08", downloads: dailyCounts("2026-10-10"),
    });
    if (path === "/repos/other/unrelated") return reply({ id: repositoryId + 1 });
    if (path.startsWith("/repositories/")) return reply({
      id: repositoryId, html_url: "https://github.com/NewOwner/dsh-prompt", owner: { login: "NewOwner" },
      stargazers_count: 0, forks_count: 0, open_issues_count: 3, archived: false, pushed_at: updated, default_branch: "main",
    });
    if (path.includes("/commits/")) return reply({ sha: "a".repeat(40) });
    if (path.includes("/contents/")) {
      assert.equal(url.searchParams.get("ref"), "a".repeat(40));
      const file = path.split("/").at(-1)!;
      const body = Buffer.from(file === "README.md" ? readme : file === "package.json" ? JSON.stringify({
        name: example.mapping.npm.name, dsh: { bundle: { patch: "./cordis.patch.yml" } },
      }) : "bundle patch data");
      return reply({ type: "file", path: file, encoding: "base64", content: body.toString("base64"), size: body.length });
    }
    return reply({ tag_name: releaseTag, published_at: updated, prerelease: false, draft: false });
  });
}

test("partial sync preserves old metrics and editorial data; README changes generate a review", async () => {
  const snapshot = blank();
  const earlier = structuredClone(example);
  await synchronize(snapshot, [example], syncFixture("first README"), config, new Report());
  const before = structuredClone(snapshot);
  const result = new Report();
  await synchronize(snapshot, [example], syncFixture("changed README", true), config, result);
  assert.deepEqual(example, earlier);
  assert.equal(snapshot.plugins[example.id].downloads?.errorCode, "HTTP_404");
  assert.equal(snapshot.plugins[example.id].downloads?.lastSuccessAt, before.plugins[example.id].downloads?.lastSuccessAt);
  const compiled = compileCatalog([example], [approved], snapshot).plugins[0];
  assert.equal(compiled.id, example.id);
  assert.equal(compiled.repositoryUrl, "https://github.com/NewOwner/dsh-prompt");
  assert.equal(compiled.metrics.github?.stars, 0);
  assert.equal(compiled.metrics.github?.forks, 0);
  assert.equal(compiled.metrics.github?.openIssuesAndPullRequests, 3);
  assert.equal(compiled.metrics.npm.downloads?.count, 0);
  assert.equal(compiled.sourceCheckedAt, example.sourceCheckedAt);
  assert.equal(compiled.verification, example.verification);
  const issues = reviewReport([example], before, snapshot, []);
  const readme = issues.find((row) => row.source === "README.md" && row.reason === "FILE_CHANGED");
  assert.equal(readme?.change?.before, before.plugins[example.id].files["README.md"].value?.hash);
  assert.equal(readme?.change?.after, snapshot.plugins[example.id].files["README.md"].value?.hash);
  assert.ok(issues.some((row) => row.reason === "REPOSITORY_REDIRECTED"));
  assert.ok(result.rows.some((row) => row.source === "npm-downloads" && row.retained));
});

test("legacy fresh repository observations fetch missing counts without conditional validators", async () => {
  const snapshot = blank();
  await synchronize(snapshot, [example], syncFixture("README"), config, new Report());
  const previous = snapshot.repositories[String(repositoryId)].repository!;
  delete previous.value!.forks;
  delete previous.value!.openIssuesAndPullRequests;
  previous.etag = '"old"';
  let requests = 0;
  const refresh = client((url, init) => {
    assert.equal(url.pathname, `/repositories/${repositoryId}`);
    assert.equal(new Headers(init?.headers).has("if-none-match"), false);
    requests++;
    return reply({ id: repositoryId, html_url: example.mapping.repositoryUrl, owner: { login: "owner" },
      stargazers_count: 0, forks_count: 5, open_issues_count: 9, archived: false, pushed_at: updated, default_branch: "main" });
  });
  await synchronize(snapshot, [example], refresh, config, new Report(), true);
  assert.equal(requests, 1);
  assert.equal(snapshot.repositories[String(repositoryId)].repository?.value?.forks, 5);
  assert.equal(snapshot.repositories[String(repositoryId)].repository?.value?.openIssuesAndPullRequests, 9);
});

test("due skips fresh observations and a new release triggers a file review", async () => {
  const snapshot = blank();
  await synchronize(snapshot, [example], syncFixture("README"), config, new Report());
  const unused = client(() => assert.fail("fresh observation should not request"));
  await synchronize(snapshot, [example], unused, config, new Report(), true);
  assert.equal(unused.total, 0);

  const entry = snapshot.repositories[String(repositoryId)];
  entry.release!.lastSuccessAt = new Date(Date.now() - 8 * 86400000).toISOString();
  const before = structuredClone(snapshot);
  const report = new Report();
  await synchronize(snapshot, [example], syncFixture("changed from release", false, undefined, "v3"), config, report, true);
  assert.equal(snapshot.plugins[example.id].filesReleaseTag, "v3");
  const notices = reviewReport([example], before, snapshot, []);
  assert.ok(notices.some((row) => row.reason === "REPOSITORY_RELEASE_CHANGED"));
  assert.ok(notices.some((row) => row.reason === "FILE_CHANGED"));
});

test("the Shanghai 03:00 run collects yesterday evening's successes and reuses today's successes", async () => {
  const snapshot = blank();
  await synchronize(snapshot, [example], syncFixture("README"), config, new Report());
  const samples = [snapshot.repositories[String(repositoryId)].repository!, snapshot.plugins[example.id].npm!,
    snapshot.plugins[example.id].downloads!];
  const now = Date.parse("2026-12-05T19:00:00Z");
  for (const record of samples) record.lastSuccessAt = "2026-12-05T15:59:59Z";
  const first = syncFixture("README");
  await synchronize(snapshot, [example], first, config, new Report(), true, now);
  assert.equal(first.requests["github-core"], 1);
  assert.equal(first.requests["npm-registry"], 1);
  assert.equal(first.requests["npm-downloads"], 1);
  for (const record of [snapshot.repositories[String(repositoryId)].repository!, snapshot.plugins[example.id].npm!,
    snapshot.plugins[example.id].downloads!]) record.lastSuccessAt = "2026-12-05T16:00:00Z";
  const second = client(() => assert.fail("already collected today"));
  await synchronize(snapshot, [example], second, config, new Report(), true, now);
  assert.equal(second.total, 0);
});

test("approved npm metadata without a bundle requires an exact published location and cannot pass admission", async () => {
  const root = example.mapping.repositoryUrl;
  const read = async () => assert.fail("no fallback proof for non-bundles");
  for (const directory of ["", "packages/subagent"]) {
    const mapping = { ...example.mapping, subpath: directory };
    const full = registry(undefined, { url: root, directory });
    const latest = { ...full.versions["2.0.0"], dsh: undefined };
    const metadata = { ...full, versions: { "2.0.0": latest } };
    const expected = { name: latest.name, repositoryUrls: [root], directory };
    assert.equal((await parseCollectedNpm(metadata, false, mapping, [root], read)).version, latest.version);
    assert.equal((await parseCollectedNpm(latest, true, mapping, [root], read)).directory, directory);
    assert.throws(() => parseNpmLatest(latest, expected), { code: "NPM_MAPPING_CONFLICT" });
    assert.throws(() => parseNpm(metadata, expected), { code: "NPM_MAPPING_CONFLICT" });
    for (const change of [{ name: "other" }, { repository: undefined }, { repository: { url: root, directory: "wrong" } }, { dsh: {} }]) {
      await assert.rejects(parseCollectedNpm({ ...latest, ...change }, true, mapping, [root], read), { code: "NPM_MAPPING_CONFLICT" });
    }
    await assert.rejects(parseCollectedNpm({ ...latest, repository: "https://github.com/other/unrelated" },
      true, mapping, [root], async () => ({ id: 999 })), { code: "NPM_MAPPING_CONFLICT" });
  }
});

test("approved packages verify repository aliases, missing metadata and tracked nested manifests", async () => {
  const pkg = registry().versions["2.0.0"];
  const root = example.mapping.repositoryUrl;
  const dir = "packages/plugin";
  const path = dir + "/package.json";
  const sha = "a".repeat(40);
  const mapping = { ...example.mapping, subpath: "", files: ["README.md", "package.json", path] };
  const alias = "https://github.com/example/previous";
  const urls = [root];
  const raw = Buffer.from(JSON.stringify(pkg));
  const file = { path, size: raw.length, type: "file", encoding: "base64", content: raw.toString("base64") };
  const release = { ...pkg, repository: { url: alias, directory: dir }, gitHead: sha };
  const calls: string[] = [];
  const read = async (url: URL) => {
    calls.push(url.pathname + url.search);
    return url.pathname.startsWith("/repos/") ? { id: mapping.repoId } : file;
  };
  const verified = await parseCollectedNpm(release, true, mapping, urls, read);
  assert.equal(verified.directory, dir);
  assert.deepEqual(calls, ["/repos/example/previous", "/repositories/" + mapping.repoId + "/contents/" + path + "?ref=" + sha]);
  const missingCommit = async (url: URL) => url.searchParams.get("ref") === sha ? null : read(url);
  assert.equal((await parseCollectedNpm(release, true, mapping, urls, missingCommit)).version, pkg.version);
  assert.equal((await parseCollectedNpm({ ...release, repository: undefined }, true, { ...mapping, subpath: dir }, urls, read)).name, pkg.name);
  await assert.rejects(parseCollectedNpm(release, true, mapping, urls, async () => ({ id: 999 })), { code: "NPM_MAPPING_CONFLICT" });
  await assert.rejects(parseCollectedNpm({ ...release, repository: { url: root, directory: "untracked" } }, true, mapping, urls, read), { code: "NPM_MAPPING_CONFLICT" });
  await assert.rejects(parseCollectedNpm({ ...release, version: "9.0.0" }, true, mapping, urls, read), { code: "NPM_MAPPING_CONFLICT" });
});

test("wrong npm mapping hides old npm metrics without changing the approval", async () => {
  const snapshot = blank();
  await synchronize(snapshot, [example], syncFixture("README"), config, new Report());
  await synchronize(snapshot, [example], syncFixture("README", false, "https://github.com/other/unrelated"), config, new Report());
  assert.equal(snapshot.plugins[example.id].npm?.errorCode, "NPM_MAPPING_CONFLICT");
  assert.equal(snapshot.plugins[example.id].downloads?.value?.count, 0);
  const plugin = compileCatalog([example], [approved], snapshot).plugins[0];
  assert.equal(plugin.metrics.npm.state, "conflict");
  assert.equal(plugin.metrics.npm.downloads, null);
  assert.equal(example.mapping.npm.state, "confirmed");
  await synchronize(snapshot, [example], syncFixture("README", false, "not-found"), config, new Report());
  assert.equal(compileCatalog([example], [approved], snapshot).plugins[0].metrics.npm.state, "conflict");
  await synchronize(snapshot, [example], syncFixture("README"), config, new Report());
  assert.equal(compileCatalog([example], [approved], snapshot).plugins[0].metrics.npm.downloads?.count, 0);
  assert.throws(() => parseNpm(registry(), { name: example.mapping.npm.name!, repositoryUrls: [example.mapping.repositoryUrl], directory: "wrong/child" }), { code: "NPM_MAPPING_CONFLICT" });
});

test("validates approval and retains previous catalog when generation fails", async () => {
  const folder = await mkdtemp(join(tmpdir(), "dsh-data-test-"));
  try {
    const path = join(folder, "catalog.json");
    await writeFile(path, "old catalog");
    await assert.rejects(publishCatalog(path, [example], [], blank()), /缺少一致/);
    assert.equal(await readFile(path, "utf8"), "old catalog");
    assert.deepEqual(compileCatalog([{ ...example, publicationStatus: "draft" }], [], blank()).plugins, []);
    assert.equal(new Set(seed.entries.map(({ id }) => id)).size, seed.entries.length);
    assert.equal(identityKey(example.mapping), repositoryId + ":");
    const lock = join(folder, "lock");
    await withLock(lock, () => assert.rejects(withLock(lock, async () => {}), /已有数据任务/));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("maps monorepo documentation and accepts multi-file DSH bundle manifests", () => {
  const item = mapping.parse({
    ...example.mapping,
    subpath: "packages/Bundle",
    files: ["package.json", "base.yml", "web.yml"],
    documentation: "docs/plugins.md",
  });
  assert.deepEqual(mappedFiles(item), ["packages/Bundle/package.json", "packages/Bundle/base.yml", "packages/Bundle/web.yml", "docs/plugins.md"]);
  assert.equal(mapping.safeParse({ ...item, documentation: "../README.md" }).success, false);
  const body = Buffer.from(JSON.stringify({
    name: example.mapping.npm.name,
    dsh: { bundle: { patch: ["./base.yml", "./web.yml"] } },
  }));
  const path = "packages/Bundle/package.json";
  const file = parseFile({ type: "file", path, encoding: "base64", content: body.toString("base64"), size: body.length }, path, "a".repeat(40), 4096);
  assert.equal(file.bundlePath, "base.yml");
});

test("syncs a release branch without replacing the default branch observation", async () => {
  const alternate = structuredClone(example);
  alternate.id = "alternate-branch";
  alternate.mapping.branch = "v8";
  alternate.mapping.subpath = "plugins/Bundle";
  alternate.mapping.files = ["bundle.yml"];
  alternate.mapping.documentation = "docs/install.md";
  alternate.mapping.npm = { state: "none", name: null, note: "Fixture", checkedAt: "2026-11-10" };
  const snapshot = blank();
  const wrapper = syncFixture("default documentation");
  const captured = new Map<string, string>();
  const http = client((url) => {
    if (url.pathname.endsWith("/commits/v8")) return reply({ sha: "b".repeat(40) });
    const file = url.pathname.split("/contents/")[1];
    if (file === "docs/install.md" || file === "plugins/Bundle/bundle.yml") {
      const ref = url.searchParams.get("ref")!;
      captured.set(file, ref);
      return reply({ type: "file", path: file, encoding: "base64", content: "YQ==", size: 1 });
    }
    return wrapper.json(url).then(({ data }) => reply(data));
  });
  await synchronize(snapshot, [example, alternate], http, config, new Report());
  assert.equal(snapshot.repositories[repositoryId].head?.value?.sha, "a".repeat(40));
  assert.equal(snapshot.repositories[repositoryId].branchHeads?.v8.value?.sha, "b".repeat(40));
  assert.deepEqual([...captured], [["plugins/Bundle/bundle.yml", "b".repeat(40)], ["docs/install.md", "b".repeat(40)]]);
});

test("oversized npm package histories fall back to a verified latest manifest", async () => {
  const snapshot = blank();
  const fixture = syncFixture("README");
  const requested: string[] = [];
  const latest = registry().versions["2.0.0"];
  const http = client((url) => {
    if (url.hostname !== "registry.npmjs.org") return fixture.json(url).then(({ data }) => reply(data));
    requested.push(url.pathname);
    if (url.pathname.endsWith("/latest")) return reply(latest);
    return reply({}, 200, { "content-length": String(5 * 1024 * 1024) });
  });
  await synchronize(snapshot, [example], http, config, new Report());
  assert.deepEqual(requested, ["/dsh-prompt", "/dsh-prompt/latest"]);
  assert.equal(snapshot.plugins[example.id].npm?.value?.version, "2.0.0");
  assert.equal(snapshot.plugins[example.id].npm?.value?.publishedAt, null);
  assert.equal(snapshot.plugins[example.id].downloads?.value?.count, 0);
  assert.throws(() => parseNpmLatest(latest, {
    name: example.mapping.npm.name!, repositoryUrls: [example.mapping.repositoryUrl], directory: "wrong",
  }), { code: "NPM_MAPPING_CONFLICT" });
});

test("sort restores URL, keeps valid zero ahead of unknown and breaks ties by stable ID", () => {
  const plugins = compileCatalog(seed.entries, seed.reviews, blank()).plugins;
  for (const entry of plugins.slice(0, 2)) {
    entry.metrics.github = { stars: 0, pushedAt: null, lastSuccessAt: updated };
    entry.metrics.npm.downloads = { count: 0, start: "2026-10-10", end: "2026-11-08", lastSuccessAt: updated };
  }
  const sort = readFilters("?sort=npm&saved=1");
  const names = findPlugins(plugins, sort, new Set([plugins[0].id, plugins[1].id, plugins[2].id])).map(({ id }) => id);
  assert.deepEqual(names, [plugins[0].id, plugins[1].id, plugins[2].id]);
  assert.equal(readFilters("?sort=unknown").sort, "recommended");
  assert.equal(writeFilters("?sort=stars&ref=guide", initialFilters), "?ref=guide");
  assert.equal(writeFilters("", sort), "?saved=1&sort=npm");
});

test("npm daily counts preserve the monthly total and compare adjacent complete UTC weeks", () => {
  const days = dailyCounts("2026-10-01").map((entry, i) => ({ ...entry, downloads: i + 1 }));
  const row = { package: "example", start: days[0].day, end: days[29].day, downloads: days };
  const parsed = parseDownloads(row, "example");
  assert.deepEqual(parsed.weeks, { current: 189, previous: 140 });
  assert.deepEqual(parsed.priorWeeks?.[0], { end: "2026-10-29", current: 182, previous: 133 });
  assert.equal(parsed.count, 465);
  assert.throws(() => parseDownloads({ ...row, downloads: days.slice(1) }, "example"));
  assert.throws(() => parseDownloads({ ...row, downloads: days.map((entry, i) => i === 27 ? days[28] : entry) }, "example"));
  assert.throws(() => parseDownloads(row, "other"), { code: "NPM_MAPPING_CONFLICT" });
});

test("weekly gain excludes stale, mixed-window and incomplete data and keeps absolute increases", () => {
  const [base] = compileCatalog([example], [approved], blank()).plugins;
  const point = (id: string, current: number, previous: number, end = "2026-11-19", category = "tools") => ({
    ...base, id, category, metrics: { ...base.metrics, npm: { ...base.metrics.npm, state: "confirmed" as const,
      downloads: { count: current + previous, end, start: "2026-10-21", lastSuccessAt: end + "T23:00:00Z", weeks: { current, previous } } } },
  });
  const now = Date.parse("2026-11-20T10:00:00Z");
  const data = [point("first", 100, 50), point("new", 10, 0), point("down", 1, 10), point("other", 900, 0, "2026-11-19", "other"),
    point("older", 600, 0, "2026-11-18"), point("today", 800, 0, "2026-11-20"), base];
  const result = weeklyRising(data, "tools", now);
  assert.equal(result.coverage, 3);
  assert.deepEqual(result.rows.map(row => [row.plugin.id, row.gain]), [["first", 50], ["new", 10]]);
  const previous = [point("a", 15, 8, "2026-11-18"), point("b", 23, 6, "2026-11-18", "other")];
  function refreshed(item: typeof previous[number]) {
    const row = point(item.id, 100, 4, "2026-11-19", item.category);
    return { ...row, metrics: { ...row.metrics, npm: { ...row.metrics.npm, downloads: { ...row.metrics.npm.downloads,
      priorWeeks: [{ ...item.metrics.npm.downloads.weeks, end: "2026-11-18" }] } } } };
  }
  const partial = [refreshed(previous[0]), previous[1]];
  assert.equal(weeklyRising(partial, "", now).end, "2026-11-18");
  assert.equal(weeklyRising(partial, "", now).coverage, 2);
  assert.equal(weeklyRising(partial, "tools", now).rows[0].gain, 7);
  assert.equal(weeklyRising(partial, "other", now).coverage, 1);
  assert.equal(weeklyRising(previous.map(refreshed), "other", now).end, "2026-11-19");
  assert.equal(weeklyRising(data, "", now + 7 * 86_400_000).coverage, 0);
});

test("a fresh legacy monthly observation is backfilled once without querying other sources", async () => {
  const snapshot = blank();
  await synchronize(snapshot, [example], syncFixture("README"), config, new Report());
  const row = snapshot.plugins[example.id];
  const old = row.downloads!;
  delete old.value!.weeks;
  old.sourceUrl = old.sourceUrl.replace("/range/", "/point/");
  const name = example.mapping.npm.name!;
  const days = dailyCounts("2026-10-01").map((entry, index) => ({ ...entry, downloads: index < 23 ? 1 : 2 }));
  const source = client(url => {
    assert.equal(url.href, downloadsUrl(name).href);
    return reply({ package: name, start: days[0].day, end: days[29].day, downloads: days });
  });
  const run = () => refreshPublishedDownloads(snapshot, [example], source, new Report(), Date.now());
  row.npmConflict = true;
  await run();
  assert.equal(source.total, 0);
  row.npmConflict = undefined;
  await run();
  await run();
  assert.equal(source.total, 1);
  assert.deepEqual(row.downloads?.value?.weeks, { current: 14, previous: 7 });
});


test("an empty latest release requires complete readable release-list evidence", async () => {
  const list = githubUrl("repos", "owner", "repo", "releases");
  const rows = Array.from({ length: 10 }, () => ({ prerelease: true, draft: false }));
  const seen: string[] = [];
  const absent = await confirmNoStableRelease(list, async url => {
    const page = url.searchParams.get("page")!;
    seen.push(page);
    return page === "1" ? rows : [];
  });
  assert.deepEqual(seen, ["1", "2"]);
  assert.equal(absent.tag, null);
  await assert.rejects(confirmNoStableRelease(list, async () => [{ draft: false, prerelease: false }]), { code: "RELEASE_UNCONFIRMED" });
  await assert.rejects(confirmNoStableRelease(list, async () => { throw Error("HTTP_404"); }), /HTTP_404/);
});
