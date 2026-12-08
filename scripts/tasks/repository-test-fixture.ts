import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { catalogDatabase } from "../../src/server/catalog/db";
import { catalogCandidate, catalogDiscoveryState, catalogObservation, catalogRelease, catalogReleaseState, type ReleaseInputPackage } from "../../src/server/catalog/schema";
import editorial from "../../content/plugins/editorial.json";
import observations from "../../data/observations/snapshot.json";
import { editorialRecord, type Observations } from "../data/schema";
import { parseRepository } from "../data/sources";

export const fixtureRelease = "repository-fixture-baseline";
export const fixtureQuery = "github:topic:dsh-plugin";
const sampleTime = "2021-01-01T00:00:00.000Z";

export function fixtureUrl(raw: string, database: "dsh_scheduler_test" | "dsh_scheduler_preview") {
  const url = new URL(raw);
  assert.ok(["postgres:", "postgresql:"].includes(url.protocol));
  assert.equal(url.hostname, "127.0.0.1");
  assert.ok(url.port && url.port !== "55432" && url.port !== "5432");
  assert.equal(url.pathname, "/" + database);
  assert.equal(url.search + url.hash, "");
  return raw;
}

export function fixtureNpmResponse(url: URL) {
  if (url.href === "https://registry.npmjs.org/dsh-prompt") {
    const version = { name: "dsh-prompt", version: "2.0.0", repository: "https://github.com/scheduler-fixture/repo-101",
      dsh: { bundle: { patch: ["index.js"] } } };
    return Response.json({ name: version.name, "dist-tags": { latest: version.version }, versions: { [version.version]: version } });
  }
  if (url.href === "https://api.npmjs.org/downloads/range/last-month/dsh-prompt") {
    const downloads = Array.from({ length: 30 }, (_, i) => ({ day: "2026-11-" + String(i + 1).padStart(2, "0"), downloads: 2 }));
    return Response.json({ package: "dsh-prompt", downloads, start: downloads[0].day, end: downloads[29].day });
  }
}

export function repositoryResponse(id: number, stars = id, owner = "scheduler-fixture") {
  return {
    id, owner: { login: owner }, html_url: `https://github.com/${owner}/repo-${id}`,
    stargazers_count: stars, forks_count: 12, open_issues_count: 7, archived: false, pushed_at: sampleTime, default_branch: "main",
    license: { spdx_id: "MIT", name: "MIT License" },
  };
}

export function repositorySample(id: number, fresh = false) {
  const at = fresh ? new Date().toISOString() : sampleTime;
  return {
    sourceUrl: "https://api.github.com/repositories/" + id,
    fetchedAt: at, lastSuccessAt: at, status: "ok" as const, errorCode: null, etag: '"old-etag"',
    value: parseRepository(repositoryResponse(id)),
  };
}

export function fixtureSnapshot() {
  const existing = observations as Observations;
  const release = Object.values(existing.repositories).find((repo) => repo.release)?.release;
  const plugins = Object.fromEntries(Object.entries(existing.plugins).filter(([, plugin]) => plugin.npm && Object.keys(plugin.files).length).slice(0, 1));
  return {
    schemaVersion: 1,
    repositories: {
      "101": { repository: repositorySample(101), release },
      "102": { repository: repositorySample(102) },
      "103": { repository: repositorySample(103) },
      "107": { repository: repositorySample(107, true) },
    },
    plugins,
  } satisfies Observations;
}

export async function seedRepositoryFixture() {
  const db = catalogDatabase();
  const template = editorialRecord.array().parse(editorial)[0];
  const items = [101, 101, 102, 103, 104, 105, 106, 107, null, 109].map((id, index) => ({
    ...template, id: "scheduler-fixture-" + index, name: "模拟插件 " + (index + 1),
    publicationStatus: id === 109 ? "unpublished" : "published",
    mapping: {
      ...template.mapping, repoId: id, repositoryUrl: `https://github.com/scheduler-fixture/repo-${id ?? "unknown"}`,
      npm: index === 0 ? template.mapping.npm : { state: "none", name: null, checkedAt: "2026-11-14", note: "模拟无公开包" },
    },
  }));
  const snapshot = fixtureSnapshot();
  const observationId = randomUUID();
  const pkg: ReleaseInputPackage = {
    schemaVersion: 1, baselineReleaseId: null, generatedAt: new Date().toISOString(),
    sourceCommit: "a".repeat(40), editorial: items, reviews: [], groups: [],
    icons: { authorLogos: {}, iconByPlugin: {} }, assets: {}, observation: { id: observationId, snapshot },
    selected: { pluginRevisionIds: [], groupRevisionIds: [] }, affectedPluginIds: [], dataFingerprint: "a".repeat(64),
  };
  await db.transaction(async (tx) => {
    await tx.insert(catalogObservation).values({ id: observationId, runId: "repository-fixture-seed", fingerprint: "a".repeat(64), snapshot, capturedAt: new Date() });
    await tx.insert(catalogDiscoveryState).values({ observationId, cursor: { [fixtureQuery]: { cursor: 40, lastCompletedAt: null } } });
    await tx.insert(catalogRelease).values({
      id: fixtureRelease, sourceCommit: pkg.sourceCommit, dataFingerprint: pkg.dataFingerprint, inputPackage: pkg, status: "succeeded",
    });
    await tx.insert(catalogReleaseState).values({ id: true, activeReleaseId: fixtureRelease });
    await tx.insert(catalogCandidate).values({
      candidateId: "repository-fixture-candidate", identity: { repoId: 110, repositoryUrl: "https://github.com/scheduler-fixture/candidate", subpath: "" },
      identityKey: "110:", status: "pending",
    });
  });
  return { pkg, observationId, snapshot };
}
