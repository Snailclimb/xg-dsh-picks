import { Suspense, type ReactNode } from "react";
import type { Plugin } from "@/data/catalog-types";
import type { readPublicCatalog } from "./public-runtime";
import { publicNpmObservations, withObservedNpm } from "./weekly-downloads";
import { publicRepositoryMetrics, withRepositoryMetrics } from "./public-repository-metrics";

type Metrics = Plugin["metrics"];
type Render = (metrics: Metrics) => ReactNode;

export function readPluginMetrics(plugin: Plugin, live: boolean, catalog: Awaited<ReturnType<typeof readPublicCatalog>>): Metrics | Promise<Metrics> {
  const metrics = live ? publicRepositoryMetrics(catalog) : undefined;
  const mapping = catalog.publishedMappings.get(plugin.id);
  if (live && mapping?.npm.state === "confirmed") {
    return Promise.all([metrics, publicNpmObservations(catalog)]).then(([repositories, observations]) =>
      withRepositoryMetrics(withObservedNpm(plugin, mapping, observations?.[plugin.id]), repositories).metrics);
  }
  if (metrics instanceof Promise) return metrics.then(snapshot => withRepositoryMetrics(plugin, snapshot).metrics);
  return withRepositoryMetrics(plugin, metrics).metrics;
}

async function ResolvedMetrics({ snapshot, children }: { snapshot: Promise<Metrics>; children: Render }) {
  return children(await snapshot);
}

export function DetailMetricBoundary({ metrics, children }: {
  metrics: Metrics | Promise<Metrics>; children: Render;
}) {
  if (!(metrics instanceof Promise)) return children(metrics);
  return <Suspense fallback={<p className="repository-metrics-pending" role="status">正在读取插件指标…</p>}>
    <ResolvedMetrics snapshot={metrics}>{children}</ResolvedMetrics>
  </Suspense>;
}
