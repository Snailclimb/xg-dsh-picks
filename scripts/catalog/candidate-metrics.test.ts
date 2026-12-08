import assert from "node:assert/strict";
import { test } from "node:test";
import { collectCandidateMetrics } from "./candidate-metrics";
import { candidateMetricsIndex } from "../data/candidate-metrics";
import { HttpClient } from "../data/http";
import { Report } from "../data/report";
import { configSchema, type Identity, type Observations } from "../data/schema";

test("candidate collection backfills, deduplicates and keeps good samples on failure", async () => {
  const now = new Date("2026-11-17T00:00:00Z");
  const old = "2026-10-01T00:00:00.000Z";
  const snapshot: Observations = { schemaVersion: 1, plugins: {}, repositories: {
    "2": { discovery: { repoId: 2, canonicalRepositoryUrl: "https://github.com/a/old", stars: 12, archived: false, observedAt: old } },
  } };
  const identity = (repoId: number | null, name: string): Identity => ({ repoId, repositoryUrl: `https://github.com/a/${name}`, subpath: "" });
  const inputs = [identity(1, "new"), { ...identity(1, "new"), subpath: "plugin" }, identity(2, "old"), identity(null, "zero"), identity(3, "mismatch")];
  const urls: string[] = [];
  const transport: typeof fetch = async input => {
    const path = new URL(String(input)).pathname;
    urls.push(path);
    if (path === "/repositories/2") return new Response("", { status: 404 });
    const data = path === "/repos/a/zero" ? { id: 4, html_url: "https://github.com/a/zero", stargazers_count: 0, archived: false }
      : { id: path === "/repositories/3" ? 99 : 1, html_url: "https://github.com/a/new", stargazers_count: 42, archived: false };
    return Response.json(data);
  };
  const config = configSchema.parse({ githubApiVersion: "2026-03-10", requestBudget: 30, timeBudgetMs: 10000, timeoutMs: 1000, maxFileBytes: 1000, pagesPerQuery: 1, pageSize: 10, newCandidates: 10, minRepositoryStars: 0, githubQueries: ["test"], npmQueries: ["test"] });
  const report = new Report();
  const result = await collectCandidateMetrics(snapshot, inputs, new HttpClient(config, undefined, transport), report, now);
  const index = candidateMetricsIndex(snapshot);
  assert.equal(result.succeeded, 2);
  assert.equal(index.get(identity(1, "new"))?.stars, 42);
  assert.equal(index.get(identity(null, "zero"))?.stars, 0);
  assert.equal(index.get(identity(2, "old"))?.stars, 12);
  assert.equal(index.get(identity(3, "mismatch")), null);
  assert.equal(urls.filter(url => url === "/repositories/1").length, 1);
  assert.ok(report.rows.some(row => row.errorCode === "REPOSITORY_ID_MISMATCH"));
  assert.ok(report.rows.some(row => row.errorCode === "HTTP_404" && row.retained));
});
