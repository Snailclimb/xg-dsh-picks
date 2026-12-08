import { avg, count, inArray } from "drizzle-orm";
import { readPublicCatalog } from "../catalog/public-runtime";
import type { CommunityFeed } from "../../lib/community";
import { database } from "./db";
import { ratings } from "./schema";

export const ratingAggregates = { average: avg(ratings.value), count: count() };

export function ratingSummary(row: { average: string | null; count: number }): CommunityFeed["rating"] {
  return {
    average: row.average === null ? null : Math.round(Number(row.average) * 10) / 10,
    count: row.count,
  };
}

export async function directoryRatings(ids?: readonly string[]) {
  const directoryIds = (await readPublicCatalog()).publicPlugins.map(({ id }) => id);
  const selected = ids ? directoryIds.filter(id => ids.includes(id)) : directoryIds;
  return aggregateRatings(selected);
}

async function aggregateRatings(selected: string[]) {
  if (!selected.length) return {};
  const rows = await database().select({ id: ratings.pluginId, ...ratingAggregates }).from(ratings)
    .where(inArray(ratings.pluginId, selected)).groupBy(ratings.pluginId);
  return Object.fromEntries(rows.map(row => [row.id, ratingSummary(row)]));
}

type RatingsEntry = { key: string; expires: number; result: ReturnType<typeof aggregateRatings> };
const runtime = globalThis as typeof globalThis & { publicRatingsCache?: RatingsEntry };

export function invalidatePublicRatings() {
  delete runtime.publicRatingsCache;
}

export async function publicDirectoryRatings() {
  const catalog = await readPublicCatalog();
  const key = JSON.stringify([catalog.releaseId, catalog.fingerprint, catalog.releaseRevision]);
  const cached = runtime.publicRatingsCache;
  if (cached?.key === key && Date.now() < cached.expires) return cached.result;

  const result = aggregateRatings(catalog.publicPlugins.map(plugin => plugin.id));
  const entry = { key, expires: Date.now() + 30_000, result };
  runtime.publicRatingsCache = entry;
  try {
    return await result;
  } catch (error) {
    if (runtime.publicRatingsCache === entry) invalidatePublicRatings();
    throw error;
  }
}
