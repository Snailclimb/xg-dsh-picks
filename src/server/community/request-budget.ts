import { isIP } from "node:net";

/** Bounded, process-local admission control; account quotas live in PostgreSQL. */
export class RequestBudget {
  private entries = new Map<string, { count: number; until: number }>();
  constructor(private capacity = 4096) {}
  take(limits: ReadonlyArray<{ key: string; max: number }>, now = Date.now(), windowMs = 60_000): number {
    const pending = [];
    let newEntries = 0;
    let retryAfter = 0;
    for (const { key, max } of limits) {
      const entry = this.entries.get(key);
      if (entry && entry.until > now) {
        if (entry.count >= max) retryAfter = Math.max(retryAfter, Math.ceil((entry.until - now) / 1000));
        pending.push({ key, count: entry.count + 1, until: entry.until });
      } else {
        newEntries++;
        pending.push({ key, count: 1, until: now + windowMs });
      }
    }
    if (retryAfter) return retryAfter;
    if (this.entries.size + newEntries > this.capacity) {
      for (const [key, entry] of this.entries) if (entry.until <= now) this.entries.delete(key);
      if (this.entries.size + newEntries > this.capacity) return Math.ceil(windowMs / 1000);
    }
    for (const { key, count, until } of pending) this.entries.set(key, { count, until });
    return 0;
  }
}

export function requestSource(request: Request, trustedHeader?: string) {
  const value = trustedHeader ? request.headers.get(trustedHeader)?.trim() : undefined;
  if (!value || !isIP(value)) return "shared";
  return isIP(value) === 6 ? new URL(`http://[${value}]/`).hostname : value;
}
const cache = globalThis as typeof globalThis & { communityRequestBudget?: RequestBudget };
export function requestRetryAfter(request: Request) {
  const budget = cache.communityRequestBudget ??= new RequestBudget();
  const write = !["GET", "HEAD", "OPTIONS"].includes(request.method);
  const kind = write ? "write" : "read";
  const source = requestSource(request, process.env.COMMUNITY_TRUSTED_IP_HEADER);
  return budget.take([
    { key: `global:${kind}`, max: write ? 1200 : 6000 },
    { key: `${kind}:${source}`, max: source === "shared" ? (write ? 120 : 1200) : (write ? 60 : 240) },
  ]);
}
