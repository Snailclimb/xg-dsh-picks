import { desc, eq, sql } from "drizzle-orm";
import { observedNpm } from "../../../scripts/data/catalog";
import type { Plugin } from "../../data/catalog-types";
import { identityKey, type Editorial, type Observations } from "../../../scripts/data/schema";
import { catalogDatabase } from "./db";
import type { readPublicCatalog } from "./public-runtime";
import { catalogObservation } from "./schema";

type Snapshot = Observations["plugins"];
let cached: { key: string; plugins: Promise<Snapshot> } | undefined;

export async function latestPluginObservations() {
  const db = catalogDatabase();
  const [latest] = await db.select({ id: catalogObservation.id, fingerprint: catalogObservation.fingerprint })
    .from(catalogObservation).orderBy(desc(catalogObservation.capturedAt), desc(catalogObservation.id)).limit(1);
  if (!latest) return;
  const key = latest.id + ":" + latest.fingerprint;
  if (cached?.key === key) return cached.plugins;
  const pending = db.select({ plugins: sql<Snapshot>`${catalogObservation.snapshot} -> 'plugins'` })
    .from(catalogObservation).where(eq(catalogObservation.id, latest.id)).then(rows => rows[0]?.plugins ?? {});
  cached = { key, plugins: pending };
  try { return await pending; }
  catch (error) { if (cached?.key === key) cached = undefined; throw error; }
}

type Catalog = Awaited<ReturnType<typeof readPublicCatalog>>;

type NpmScope = Pick<Catalog, "releaseId" | "fingerprint" | "releaseRevision">;
type NpmCacheEntry = { snapshot?: Snapshot; refreshAfter: number; pending?: Promise<Snapshot | undefined> };

export function createPublicNpmReader(read: () => Promise<Snapshot | undefined>) {
  let current: { key: string; entry: NpmCacheEntry } | undefined;

  return function publicNpmObservations(scope: NpmScope, keepAlive?: (refresh: Promise<void>) => void) {
    if (!scope.releaseId) return;
    const key = JSON.stringify([scope.releaseId, scope.fingerprint, scope.releaseRevision]);
    if (current?.key !== key) current = { key, entry: { refreshAfter: 0 } };
    const { entry } = current;
    if (Date.now() < entry.refreshAfter) return entry.snapshot;

    if (!entry.pending) {
      const refresh = read().then(snapshot => {
        entry.snapshot = snapshot ?? {};
        entry.refreshAfter = Date.now() + 30_000;
      }, () => {
        entry.refreshAfter = Date.now() + 5_000;
      });
      keepAlive?.(refresh);
      // A cold page can fall back to its published metrics while the same read
      // continues. Keep it in flight until it settles, even after the deadline.
      let timer: ReturnType<typeof setTimeout>;
      const deadline = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 1_500); });
      entry.pending = Promise.race([refresh.then(() => entry.snapshot), deadline]);
      void refresh.then(() => {
        clearTimeout(timer);
        entry.pending = undefined;
      });
    }
    return entry.snapshot ?? entry.pending;
  };
}

const runtime = globalThis as typeof globalThis & { dshPublicNpmReader?: ReturnType<typeof createPublicNpmReader> };
export const publicNpmObservations = runtime.dshPublicNpmReader ??= createPublicNpmReader(latestPluginObservations);

function newer<T extends { lastSuccessAt: string }>(baseline: T | null, sample: T | null) {
  return sample && (!baseline || Date.parse(sample.lastSuccessAt) >= Date.parse(baseline.lastSuccessAt)) ? sample : baseline;
}

export function withObservedNpm(plugin: Plugin, mapping: Editorial["mapping"] | undefined, observation: Snapshot[string] | undefined): Plugin {
  const baseline = plugin.metrics.npm;
  if (!mapping || mapping.npm.state !== "confirmed" || !observation || observation.identity !== identityKey(mapping) ||
      observation.npmName !== mapping.npm.name || baseline.name !== mapping.npm.name ||
      (baseline.state !== "confirmed" && baseline.state !== "conflict")) return plugin;
  const observed = observedNpm(mapping, observation);
  if (observed.state === "conflict") return { ...plugin, metrics: { ...plugin.metrics, npm: observed } };
  if (!observed.version) return plugin;
  const version = newer(baseline.version, observed.version);
  const downloads = newer(baseline.downloads, observed.downloads);
  return { ...plugin, metrics: { ...plugin.metrics, npm: { ...observed, version, downloads } } };
}

export async function pluginsWithWeeklyDownloads(catalog: Catalog) {
  if (!catalog.releaseId) return catalog.publicPlugins;
  const observations = await latestPluginObservations();
  if (!observations) return catalog.publicPlugins;
  return catalog.publicPlugins.map(plugin => {
    const mapping = catalog.publishedMappings.get(plugin.id);
    const baseline = plugin.metrics.npm;
    const observation = observations[plugin.id];
    if (!mapping || !observation || baseline.state !== "confirmed") return plugin;
    const npm = observedNpm(mapping, observation);
    if (npm.state === "confirmed" && npm.version && baseline.downloads?.weeks &&
        (!npm.downloads?.weeks || npm.downloads.end < baseline.downloads.end)) return plugin;
    return { ...plugin, metrics: { ...plugin.metrics, npm } };
  });
}
