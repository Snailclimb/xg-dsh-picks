/** Disposable worker process for the integration test and browser preview. */
import { setTimeout as delay } from "node:timers/promises";
import { closeCatalogDatabase } from "../../src/server/catalog/db";
import { schedulerCron } from "../../src/server/repository-sync/config";
import { startRepositoryWorker } from "../../src/server/repository-sync/worker";
import config from "../data/config.json";
import { configSchema } from "../data/schema";
import { fixtureNpmResponse, fixtureUrl, repositoryResponse } from "./repository-test-fixture";

async function main() {
  const crash = process.argv[2] === "crash";
  fixtureUrl(process.env.DATABASE_URL ?? "", crash ? "dsh_scheduler_test" : "dsh_scheduler_preview");
  const worker = await startRepositoryWorker({
    cron: schedulerCron(), config: configSchema.parse(config),
    queueOptions: crash ? { expireInSeconds: 15, retryDelay: 1 } : undefined,
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const npm = fixtureNpmResponse(url);
      if (npm) return npm;
      const id = Number(url.pathname.split("/").at(-1));
      console.log("FIXTURE_FETCH " + id);
      if (crash) return new Promise<Response>(() => undefined);
      if (id === 101) {
        await delay(9_000, undefined, { signal: init?.signal ?? undefined });
        return Response.json({ ...repositoryResponse(id, 180, "fixture-renamed"), archived: true });
      }
      if (id === 102) return new Response(null, { status: 304 });
      if (id === 103) return new Response(null, { status: 404 });
      if (id === 104) return new Response(null, { status: 503 });
      if (id === 105) return new Response(null, { status: 429, headers: { "Retry-After": "120" } });
      return Response.json(repositoryResponse(id));
    },
  });
  console.log("FIXTURE_WORKER_READY");
  const stop = () => void worker.stop().then(closeCatalogDatabase);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

void main().catch(async (error) => {
  console.error(error);
  await closeCatalogDatabase();
  process.exitCode = 1;
});
