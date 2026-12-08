import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import defaults from "../data/config.json";
import { configSchema, type Observations } from "../data/schema";
import { createDailyHttp, readCollectionState, writeCollectionState } from "./collection-runtime";

import { checkQueue, discover } from "../data/candidates";
import { HttpClient, initialDownloadPacing } from "../data/http";
import { scheduledDownloadIntervalMs } from "../data/collection-batches";
import { Report } from "../data/report";

const config = configSchema.parse(defaults);
const url = new URL("https://api.github.com/repositories/1");
test("database collector really waits before retrying a short 429", async () => {
  const calls: number[] = [];
  const client = createDailyHttp(config, undefined, async () => {
    calls.push(Date.now());
    return new Response("{}", calls.length === 1 ? { status: 429, headers: { "retry-after": "1" } } : {});
  });
  await client.json(url);
  assert.equal(calls.length, 2);
  assert.ok(calls[1] - calls[0] >= 1000);
});
test("database collector stops after wall-clock budget expires", async () => {
  const client = createDailyHttp({ ...config, timeBudgetMs: 10 }, undefined, async () => new Response("{}"));
  await sleep(30);
  await assert.rejects(client.json(url), { code: "BUDGET" });
  assert.equal(client.total, 0);
});

test("database collector retries transient failures with real backoff and stops after four attempts", async () => {
  const calls: number[] = [];
  const client = createDailyHttp(config, undefined, async () => {
    calls.push(Date.now());
    return new Response("{}", { status: 503 });
  });
  await assert.rejects(client.json(url), { code: "UPSTREAM" });
  assert.equal(calls.length, 4);
  for (let i = 1; i < calls.length; i++) assert.ok(calls[i] - calls[i - 1] >= 250 * 2 ** (i - 1));
});

test("long cooldown survives a JSON database checkpoint and does not block npm downloads", async () => {
  const first = createDailyHttp(config, undefined, async () => new Response("{}", { status: 429, headers: { "retry-after": "60" } }));
  await assert.rejects(first.json(url), { code: "RATE_LIMIT_DEFERRED" });
  const queries = { "github:topic:dsh-plugin": { cursor: 40, lastCompletedAt: null } };
  const state = readCollectionState(JSON.parse(JSON.stringify(writeCollectionState(queries, first))));
  assert.deepEqual(state.queries, queries);
  let calls = 0;
  const next = createDailyHttp(config, undefined, async () => { calls++; return new Response("{}"); }, state);
  await assert.rejects(next.json(url), { code: "RATE_LIMIT_DEFERRED" });
  assert.equal(calls, 0);
  await next.json(new URL("https://api.npmjs.org/downloads/point/last-month/example"));
  assert.equal(calls, 1);
  assert.deepEqual(readCollectionState(queries), { queries, cooldowns: {}, npmDownloads: initialDownloadPacing });
  assert.deepEqual(writeCollectionState(queries, { cooldowns: { "github-core": 1 } }).cooldowns, {});
  const resumed = createDailyHttp(config, undefined, async () => new Response("{}"), { ...state, cooldowns: { "github-core": Date.now() - 1 } });
  await resumed.json(url);
});

test("an older download checkpoint retains its slower pace through a second throttle after 12 successes", async () => {
  let now = 100_000;
  const legacy = { version: 1, cooldowns: {}, queries: {}, npmDownloads: { consecutive429: 1, intervalMs: 2000, nextRequestAt: 0 } };
  const state = readCollectionState(legacy);
  let limited = false;
  const download = new URL("https://api.npmjs.org/downloads/range/last-month/example");
  const client = (saved: typeof state) => new HttpClient(config, undefined, async () =>
    new Response("{}", { status: limited ? 429 : 200 }), () => now, async ms => { now += ms; },
    saved.cooldowns, saved.npmDownloads);
  const first = client(state);
  for (let i = 0; i < 12; i++) await first.json(download);
  const resumed = client(readCollectionState(writeCollectionState({}, first, now)));
  assert.equal(resumed.npmDownloads?.recoverySuccesses, 12);
  assert.equal(resumed.npmDownloads?.intervalMs, 2000);
  await resumed.json(url);
  limited = true;
  await assert.rejects(resumed.json(download), { code: "RATE_LIMIT_DEFERRED" });
  assert.equal(resumed.npmDownloads?.intervalMs, 4000);
  assert.equal(resumed.npmDownloads?.recoverySuccesses, 0);
  assert.equal(resumed.npmDownloads?.consecutive429, 1);
});

test("a scheduled collector upgrades legacy pacing and preserves the 30s floor across checkpoints", async () => {
  let now = 0;
  const sends: number[] = [];
  const download = new URL("https://api.npmjs.org/downloads/range/last-month/example");
  const transport = async () => {
    sends.push(now);
    return new Response("{}", { status: sends.length === 2 ? 429 : 200 });
  };
  const client = (saved: ReturnType<typeof readCollectionState>) => new HttpClient(config, undefined, transport,
    () => now, async delay => { now += delay; }, saved.cooldowns, saved.npmDownloads, undefined, scheduledDownloadIntervalMs);
  const first = client(readCollectionState(undefined));
  await first.json(download);
  const next = client(readCollectionState(writeCollectionState({}, first, now)));
  await assert.rejects(next.json(download), { code: "RATE_LIMIT_DEFERRED" });
  assert.deepEqual(sends, [0, 30_000]);
  assert.equal(next.npmDownloads?.intervalMs, 60_000);
  await next.json(url);
  assert.equal(next.npmDownloads?.consecutive429, 1);
  now = next.cooldowns["npm-downloads"]!;
  const recovered = client(readCollectionState(writeCollectionState({}, next, now)));
  await recovered.json(download);
  assert.equal(recovered.npmDownloads?.consecutive429, 0);
  assert.equal(recovered.npmDownloads?.intervalMs, 60_000);
});

test("daily clients share the one-second download spacing across a persisted handoff", async () => {
  const download = new URL("https://api.npmjs.org/downloads/range/last-month/example");
  const transport = async () => Response.json({});
  const first = createDailyHttp(config, undefined, transport);
  const start = Date.now();
  await first.json(download);
  const saved = readCollectionState(writeCollectionState({}, first));
  assert.ok(saved.npmDownloads.nextRequestAt >= start + 1000);
  let calledAt = 0;
  const second = createDailyHttp(config, undefined, async () => { calledAt = Date.now(); return Response.json({}); }, saved);
  await second.json(download);
  assert.ok(calledAt >= saved.npmDownloads.nextRequestAt);
});

for (const failure of ["budget", "rate-limit"] as const) {
  test(`npm discovery resumes the unfinished package after ${failure}`, async () => {
    const small = { ...config, githubQueries: [], npmQueries: ["dsh-plugin"], pagesPerQuery: 1, pageSize: 3 };
    let queue = checkQueue({ schemaVersion: 1, items: [], queries: {} });
    const snapshot: Observations = { schemaVersion: 1, repositories: {}, plugins: {} };
    const packages = ["first", "second", "third"];
    const offsets: number[] = [];
    let throttled = false;
    const transport: typeof fetch = async (input) => {
      const target = new URL(String(input));
      if (target.hostname === "api.github.com") {
        const name = target.pathname.split("/").at(-1)!;
        return Response.json({ id: packages.indexOf(name) + 1, html_url: `https://github.com/example/${name}`, stargazers_count: 50, archived: false });
      }
      if (target.pathname === "/-/v1/search") {
        const offset = Number(target.searchParams.get("from"));
        offsets.push(offset);
        return Response.json({ total: 3, objects: packages.slice(offset).map((name) => ({ package: { name } })) });
      }
      const name = target.pathname.slice(1);
      if (failure === "rate-limit" && name === "second" && !throttled) {
        throttled = true;
        return new Response("{}", { status: 429, headers: { "retry-after": "60" } });
      }
      return Response.json({ "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { name, repository: `https://github.com/example/${name}` } } });
    };
    const first = createDailyHttp({ ...small, requestBudget: failure === "budget" ? 3 : 10 }, undefined, transport);
    await discover(queue, [], snapshot, first, small, new Report(), true);
    assert.equal(queue.queries["npm:dsh-plugin"].cursor, 1);
    assert.equal(queue.queries["npm:dsh-plugin"].lastCompletedAt, null);
    assert.deepEqual(queue.queries["npm:dsh-plugin"].pending?.npmPackages, ["second"]);
    assert.deepEqual(queue.items.flatMap((item) => item.npmPackages), ["first"]);
    const saved = JSON.parse(JSON.stringify({ items: queue.items, state: writeCollectionState(queue.queries, first) }));
    const state = readCollectionState(saved.state);
    queue = checkQueue({ schemaVersion: 1, items: saved.items, queries: state.queries });
    // Simulate the next scheduled run after the persisted cooldown has expired.
    const readyState = writeCollectionState(state.queries, state, Date.now() + 61_000);
    await discover(queue, [], snapshot, createDailyHttp(small, undefined, transport, readCollectionState(readyState)), small, new Report(), true);
    assert.deepEqual(offsets, [0, 1]);
    assert.deepEqual(queue.items.flatMap((item) => item.npmPackages), packages);
    assert.equal(queue.queries["npm:dsh-plugin"].cursor, 0);
    assert.ok(queue.queries["npm:dsh-plugin"].lastCompletedAt);
  });
}
