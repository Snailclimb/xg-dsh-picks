import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { verifyServingRelease } from "./release-site";
import { activeBaseline } from "../../src/server/catalog/store";
import { closeCatalogDatabase } from "../../src/server/catalog/db";
import { readRepositorySchedule } from "../../src/server/repository-sync/runs";

const updates = z.object({
  completedAt: z.iso.datetime(), releaseId: z.string(), failed: z.number().int(), deferred: z.boolean(),
});
const collection = z.object({
  completedAt: z.iso.datetime(),
  avatars: z.object({ failed: z.number() }),
  candidateAvatars: z.object({ failed: z.number() }),
  outcomes: z.record(z.string(), z.object({ failed: z.number(), deferred: z.number() })),
});

async function readHeartbeat(file: string, maxMs: number) {
  const value = JSON.parse(await readFile(file, "utf8"));
  const time = Date.parse(value.completedAt);
  if (!Number.isFinite(time) || Date.now() - time > maxMs || time > Date.now() + 60_000) throw new Error("STALE_HEARTBEAT");
  return value;
}

async function main() {
  const results = await Promise.allSettled([
    verifyServingRelease(process.env.DSH_RELEASE_SITE_URL ?? ""),
    readRepositorySchedule(),
    activeBaseline(),
    readHeartbeat("/var/lib/dsh-picks/updates.json", 30 * 60_000).then(value => updates.parse(value)),
    readHeartbeat("/var/lib/dsh-picks/collection.json", 30 * 3600_000).then(value => collection.parse(value)),
  ] as const);
  const [web, repo, baseline, update, collect] = results;
  const issues: string[] = [];
  if (web.status !== "fulfilled") issues.push("WEB_RELEASE_UNAVAILABLE");
  else if (baseline.status !== "fulfilled" || baseline.value?.release.id !== web.value) issues.push("ACTIVE_CATALOG_RELEASE_MISMATCH");
  if (repo.status !== "fulfilled" || repo.value.availability !== "ready" || !repo.value.enabled || !repo.value.online) {
    issues.push("REPOSITORY_WORKER_OFFLINE");
  } else if (repo.value.latest && ["partial", "failed", "interrupted"].includes(repo.value.latest.status)) {
    issues.push("REPOSITORY_LAST_ATTEMPT_DEGRADED");
  }
  if (update.status !== "fulfilled" || web.status !== "fulfilled" || update.value.releaseId !== web.value) {
    issues.push("UPDATES_HEARTBEAT_MISSING_STALE_OR_WRONG_RELEASE");
  } else {
    if (update.value.failed) issues.push("UPDATES_UPSTREAM_FAILURES");
    if (update.value.deferred) issues.push("UPDATES_GITHUB_RATE_LIMIT");
  }
  if (collect.status !== "fulfilled") issues.push("COLLECTION_MISSING_OR_STALE");
  else if (Object.values(collect.value.outcomes).some(value => value.failed || value.deferred)) issues.push("COLLECTION_DEGRADED");
  if (collect.status === "fulfilled" && (collect.value.avatars.failed || collect.value.candidateAvatars.failed)) issues.push("COLLECTION_AVATARS_FAILED");
  const backup = spawnSync(process.execPath, ["scripts/ops/db-archive.mjs", "check"], { stdio: "inherit", timeout: 10_000 });
  if (backup.status !== 0) issues.push("BACKUP_MISSING_STALE_OR_INVALID");
  console.log(JSON.stringify({ release: web.status === "fulfilled" ? web.value : null, issues }));
  if (issues.length) process.exitCode = 1;
}

void main().catch(() => { console.error("HEALTH_CHECK_FAILED"); process.exitCode = 1; }).finally(closeCatalogDatabase);
