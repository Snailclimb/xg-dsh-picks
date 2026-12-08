import type { Editorial } from "./schema";
import { downloadBatchSize } from "./sources";

export const metadataSlots = [180, 210, 240, 270, 300];
export const downloadSlots = [600, 630, 660, 690];
export const scheduledDownloadIntervalMs = 30_000;

export function shanghaiMinute(now: number) {
  const local = new Date(now + 8 * 3_600_000);
  return local.getUTCHours() * 60 + local.getUTCMinutes();
}

// Assign before applying freshness or cooldowns. Removing completed items on a
// retry must never move an unopened package into the current batch.
export function releasedMetrics(plugins: Editorial[], now: number) {
  const minute = shanghaiMinute(now);
  const repos = [...new Set(plugins.flatMap(p => p.mapping.repoId === null ? [] : [p.mapping.repoId]))].sort((a, b) => a - b);
  const names = [...new Set(plugins.flatMap(p => p.mapping.repoId !== null && p.mapping.npm.state === "confirmed" ? [p.mapping.npm.name] : []))].sort();
  const ordinary = names.filter(name => !name.startsWith("@"));
  const groups: string[][] = [];
  for (let i = 0; i < ordinary.length; i += downloadBatchSize) groups.push(ordinary.slice(i, i + downloadBatchSize));
  for (const name of names) if (name.startsWith("@")) groups.push([name]);
  return {
    repositories: new Set(repos.filter((_, i) => metadataSlots[i % metadataSlots.length] <= minute)),
    versions: new Set(names.filter((_, i) => metadataSlots[i % metadataSlots.length] <= minute)),
    downloads: new Set(groups.filter((_, i) => downloadSlots[i % downloadSlots.length] <= minute).flat()),
  };
}
