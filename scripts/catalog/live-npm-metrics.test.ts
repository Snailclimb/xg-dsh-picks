import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import editorial from "../../content/plugins/editorial.json";
import snapshot from "../../data/observations/snapshot.json";
import { PublicPluginMetrics } from "../../src/components/plugin-metrics";
import { publishedComponentPlugins } from "../../src/data/public-catalog";
import { createPublicNpmReader, withObservedNpm } from "../../src/server/catalog/weekly-downloads";
import { editorialRecord, type Observations } from "../data/schema";

test("detail freshness follows each successful npm observation for the published package", () => {
  const id = "featherhunter-dsh-prompt";
  const original = publishedComponentPlugins.find(plugin => plugin.id === id)!;
  const mapping = editorialRecord.parse(editorial.find(plugin => plugin.id === id)).mapping;
  const observation = structuredClone((snapshot as Observations).plugins[id]);
  const old = "2026-11-17T03:51:17.000Z";
  const recent = "2026-12-01T07:14:30.000Z";
  const npm = original.metrics.npm;
  const plugin = { ...original, metrics: { github: { ...original.metrics.github!, lastSuccessAt: recent },
    npm: { ...npm, version: { ...npm.version!, lastSuccessAt: old }, downloads: { ...npm.downloads!, lastSuccessAt: old } } } };
  const version = observation.npm!;
  const downloads = observation.downloads!;
  Object.assign(version, { status: "not-modified", lastSuccessAt: recent, fetchedAt: recent, errorCode: null });
  Object.assign(downloads, { status: "error", lastSuccessAt: old, fetchedAt: recent, errorCode: "HTTP_404" });

  const render = () => {
    const { metrics } = withObservedNpm(plugin, mapping, observation);
    return renderToStaticMarkup(createElement(PublicPluginMetrics, { plugin, metrics, freshnessAt: Date.parse(recent) }));
  };
  assert.match(render(), /待更新/);
  assert.equal(withObservedNpm(plugin, mapping, observation).metrics.npm.downloads?.lastSuccessAt, old);
  Object.assign(downloads, { status: "ok", lastSuccessAt: recent, fetchedAt: recent, errorCode: null });
  downloads.value!.count = 0;
  const html = render();
  assert.doesNotMatch(html, /待更新/);
  assert.match(html, /数据更新于.*?2026-12-01/);
  assert.equal(withObservedNpm(plugin, mapping, observation).metrics.npm.downloads?.count, 0);
  version.lastSuccessAt = "2026-11-01T00:00:00.000Z";
  assert.equal(withObservedNpm(plugin, mapping, observation).metrics.npm.version?.lastSuccessAt, old);
  assert.equal(withObservedNpm(plugin, mapping, { ...observation, identity: "unpublished:" }), plugin);
  assert.equal(withObservedNpm(plugin, mapping, { ...observation, npmName: "another-package" }), plugin);
  assert.equal(withObservedNpm(plugin, mapping, { ...observation, npmConflict: true }).metrics.npm.state, "conflict");
});

test("public npm reads share a refresh and retain the last snapshot through slow reads and failures", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const read = () => Promise.withResolvers<Observations["plugins"]>();
  let query = read();
  let calls = 0;
  const observations = createPublicNpmReader(() => { calls++; return query.promise; });
  const scope = { releaseId: "published", fingerprint: "abc", releaseRevision: "1" };
  const first = observations(scope);
  assert.equal(observations(scope), first);
  t.mock.timers.tick(1_500);
  assert.equal(await first, undefined);
  assert.equal(await observations(scope), undefined);
  assert.equal(calls, 1);

  const warm = (snapshot as Observations).plugins;
  query.resolve(warm);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(observations(scope), warm);

  t.mock.timers.tick(30_000);
  query = read();
  assert.equal(observations(scope), warm);
  assert.equal(observations(scope), warm);
  query.reject(new Error("connection lost"));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(observations(scope), warm);
  assert.equal(calls, 2);

  t.mock.timers.tick(5_000);
  query = read();
  assert.equal(observations(scope), warm);
  const recovered = { ...warm };
  query.resolve(recovered);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(observations(scope), recovered);
  assert.equal(calls, 3);

  query = read();
  const switched = observations({ ...scope, releaseRevision: "2" });
  query.reject(new Error("unavailable"));
  assert.equal(await switched, undefined);
  assert.equal(calls, 4);
});
