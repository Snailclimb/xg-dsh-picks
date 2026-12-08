// Installed on the host so retained releases can use the same promotion and rollback gate.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve, basename } from "node:path";
import { pathToFileURL } from "node:url";

function unitState(worker) {
  const output = execFileSync("systemctl", ["show", "dsh-picks-" + worker + ".service",
    "--property=ActiveState,MainPID,InvocationID"], { encoding: "utf8", timeout: 3000 });
  return Object.fromEntries(output.trim().split("\n").map(line => line.split("=")));
}

export function isCurrentWorker(state, ready, release) {
  return state.ActiveState === "active" && /^[1-9]\d*$/.test(state.MainPID) &&
    /^[0-9a-f]{32}$/.test(state.InvocationID) && ready.invocationId === state.InvocationID &&
    ready.pid === Number(state.MainPID) && ready.release === release;
}

export function currentSince(timestamp, start) {
  const value = new Date(timestamp).getTime();
  return value >= start && value <= Date.now() + 1000;
}

async function probe() {
  const app = createRequire(resolve("package.json"));
  const { verifyServingRelease } = app("./scripts/ops/release-site.ts");
  const { readRepositorySchedule } = app("./src/server/repository-sync/runs.ts");
  const { closeCatalogDatabase } = app("./src/server/catalog/db.ts");
  const { activeBaseline } = app("./src/server/catalog/store.ts");
  try {
    const [catalog, repo, baseline] = await Promise.all([
      verifyServingRelease("http://127.0.0.1:3225"), readRepositorySchedule(), activeBaseline(),
    ]);
    if (baseline?.release.id !== catalog) throw new Error("ACTIVE_CATALOG_RELEASE_MISMATCH");
    if (repo.availability !== "ready" || !repo.enabled || !repo.online) throw new Error("REPOSITORY_WORKER_OFFLINE");
    const directory = realpathSync(".");
    const started = Number(process.argv[2]);
    for (const worker of ["updates", "repository"]) {
      const state = unitState(worker);
      if (state.ActiveState !== "active" || !/^[1-9]\d*$/.test(state.MainPID) ||
          realpathSync("/proc/" + state.MainPID + "/cwd") !== directory) throw new Error(worker + " is not serving this release");
      if (existsSync("scripts/ops/worker-ready.ts")) {
        const ready = JSON.parse(readFileSync("/var/lib/dsh-picks/" + worker + ".ready", "utf8"));
        if (!isCurrentWorker(state, ready, basename(directory))) throw new Error(worker + " has no current readiness record");
      } else if (worker === "repository") {
        if (!currentSince(repo.heartbeatAt, started)) throw new Error("Waiting for repository heartbeat");
      } else {
        // Older accepted applications report readiness only after their first update cycle.
        const heartbeat = JSON.parse(readFileSync("/var/lib/dsh-picks/updates.json", "utf8"));
        if (heartbeat.releaseId !== catalog || !currentSince(heartbeat.completedAt, started)) throw new Error("Waiting for updates heartbeat");
      }
    }
    execFileSync(process.execPath, ["scripts/ops/db-archive.mjs", "check"], { stdio: "inherit", timeout: 10000 });
  } finally { await closeCatalogDatabase(); }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) probe().catch(error => {
  console.error("Release probe failed:", error.code ?? error.message);
  process.exitCode = 1;
});
