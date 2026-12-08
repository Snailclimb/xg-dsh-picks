import { downloadSlots, metadataSlots, shanghaiMinute } from "../../../scripts/data/collection-batches";
import cronParser from "cron-parser";

export const repositoryQueue = "repository-sync";
export const startWorkerAction = "repository_sync.start_worker";
export const scheduleQueue = "repository-sync-schedule";
export const scheduleTimezone = "Asia/Shanghai";
export const defaultCron = "0,30 3-5,10-11 * * *";
const legacyDailyCron = "0 3 * * *";
export const workerHeartbeatMs = 10_000;
export { workerOnlineMs } from "../../lib/task-time";
export const runExpirySeconds = 12 * 60;
export const runRetryLimit = 2;

export function schedulerEnabled() {
  return process.env.REPOSITORY_SCHEDULER_ENABLED === "1";
}

export function scheduleOccurrence(cron: string, direction: "next" | "prev", now = new Date()) {
  const expression = cronParser.parseExpression(cron, { tz: scheduleTimezone, currentDate: now });
  let occurrence = expression[direction]().toDate();
  const slots = [...metadataSlots, ...downloadSlots];
  while (cron === defaultCron && !slots.includes(shanghaiMinute(+occurrence))) occurrence = expression[direction]().toDate();
  return occurrence;
}

export function schedulerCron() {
  const cron = process.env.REPOSITORY_SCHEDULER_CRON?.trim() || defaultCron;
  if (cron.split(/\s+/).length !== 5) throw new Error("REPOSITORY_SCHEDULER_CRON_INVALID");
  scheduleOccurrence(cron, "next");
  return cron === legacyDailyCron ? defaultCron : cron;
}
