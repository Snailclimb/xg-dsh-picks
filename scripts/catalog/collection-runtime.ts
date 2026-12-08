import { z } from "zod";
import { sql } from "drizzle-orm";
import type { CatalogWriter } from "../../src/server/catalog/db";
import { catalogDiscoveryState } from "../../src/server/catalog/schema";
import { checkQueue, type Queue } from "../data/candidates";
import { HttpClient, initialDownloadPacing, normalDownloadIntervalMs, type Cooldowns, type DownloadPacing } from "../data/http";
import type { Config } from "../data/schema";

const cooldownSchema = z.object({
  "github-core": z.number().finite().nonnegative().optional(),
  "github-search": z.number().finite().nonnegative().optional(),
  "npm-registry": z.number().finite().nonnegative().optional(),
  "npm-downloads": z.number().finite().nonnegative().optional(),
  "github-raw": z.number().finite().nonnegative().optional(),
});
const pacingSchema = z.object({
  recoverySuccesses: z.number().int().nonnegative().default(0),
  consecutive429: z.number().int().nonnegative(),
  intervalMs: z.number().int().min(normalDownloadIntervalMs),
  nextRequestAt: z.number().finite().nonnegative(),
});
const stateSchema = z.object({
  version: z.literal(1), queries: z.record(z.string(), z.unknown()), cooldowns: cooldownSchema,
  npmDownloads: pacingSchema.optional(),
});

// Older rows contain only the discovery query map. No database migration is needed.
export function readCollectionState(value: unknown) {
  const raw = value ?? {};
  const state = typeof raw === "object" && raw !== null && "version" in raw
    ? stateSchema.parse(raw) : { queries: raw, cooldowns: {}, npmDownloads: undefined };
  const queries = checkQueue({ schemaVersion: 1, items: [], queries: state.queries }).queries;
  return { queries, cooldowns: state.cooldowns as Cooldowns, npmDownloads: state.npmDownloads ?? { ...initialDownloadPacing } };
}

type SourceLimits = { cooldowns: Cooldowns; npmDownloads?: DownloadPacing };

export function writeCollectionState(queries: Queue["queries"], limits: SourceLimits, now = Date.now()) {
  const pacing = limits.npmDownloads ?? initialDownloadPacing;
  return {
    version: 1, queries,
    cooldowns: Object.fromEntries(Object.entries(limits.cooldowns).filter(([, until]) => until > now)),
    npmDownloads: { ...pacing, nextRequestAt: pacing.nextRequestAt > now ? pacing.nextRequestAt : 0 },
  };
}

export function createDailyHttp(
  config: Config, token?: string, transport: typeof fetch = fetch,
  saved = readCollectionState(undefined), db?: Pick<CatalogWriter, "insert">, downloadIntervalMs?: number,
) {
  // Both callers own the catalog session lock. Persist a throttle before continuing
  // other work so a restart / failed snapshot commit cannot forget the server's limit.
  async function saveCooldown(until: number, npmDownloads: DownloadPacing) {
    if (!db) return;
    const cooldowns = { ...saved.cooldowns, "npm-downloads": until };
    const cursor = writeCollectionState(saved.queries, { cooldowns, npmDownloads });
    await db.insert(catalogDiscoveryState).values({ id: true, cursor, revision: 1 }).onConflictDoUpdate({
      target: catalogDiscoveryState.id,
      set: { cursor, revision: sql`${catalogDiscoveryState.revision} + 1`, updatedAt: new Date() },
    });
  }
  return new HttpClient(config, token, transport, undefined, undefined, saved.cooldowns, saved.npmDownloads, saveCooldown, downloadIntervalMs);
}
