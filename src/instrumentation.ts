import { PHASE_PRODUCTION_BUILD } from "next/constants";

export async function register() {
  if (process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD) return;
  const autoStart = process.env.REPOSITORY_WORKER_AUTOSTART ?? process.env.DSH_WEB_WORKER_DEFAULT;
  if (process.env.NEXT_RUNTIME === "nodejs" && autoStart === "1") {
    const { superviseRepositoryWorker } = await import("./server/repository-sync/service");
    superviseRepositoryWorker();
  }
}
