import type { Plugin } from "../data/catalog-types";
import { isStale } from "./metrics";

const day = 86_400_000;
export function weekDate(end: string, offset: number) {
  return new Date(Date.parse(end) + offset * day).toISOString().slice(0, 10);
}

export function weeklyRising(plugins: readonly Plugin[], category: string, now: number) {
  const today = new Date(now).toISOString().slice(0, 10);
  type Row = { plugin: Plugin; current: number; previous: number; end: string };
  const periods = new Map<string, Row[]>();
  for (const plugin of plugins) {
    const { state, downloads } = plugin.metrics.npm;
    if (state !== "confirmed" || !downloads?.weeks || downloads.end >= today) continue;
    const seen = new Set<string>();
    for (const period of [{ end: downloads.end, ...downloads.weeks }, ...(downloads.priorWeeks ?? [])]) {
      if (period.end > downloads.end || seen.has(period.end) || isStale(period.end + "T23:59:59Z", now)) continue;
      seen.add(period.end);
      const bucket = periods.get(period.end) ?? [];
      bucket.push({ plugin, ...period });
      periods.set(period.end, bucket);
    }
  }
  // Switch all categories together when the newer window covers as many published plugins.
  const [end, periodRows] = [...periods].sort(([a, x], [b, y]) => y.length - x.length || b.localeCompare(a))[0] ?? ["", []];
  const comparable = periodRows.filter(row => !category || row.plugin.category === category);
  const rows = comparable.map(row => ({ ...row, gain: row.current - row.previous }))
    .filter(row => row.gain > 0)
    .sort((a, b) => b.gain - a.gain || b.current - a.current || a.plugin.id.localeCompare(b.plugin.id, "en")).slice(0, 10);
  return { end, coverage: comparable.length, rows };
}
