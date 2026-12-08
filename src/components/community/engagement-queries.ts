import type { QueryClient } from "@tanstack/react-query";
import { commentOwnershipIdLimit, communityRequestUrlLimit } from "@/lib/community";
import type { Engagement } from "@/lib/notifications";
import { communityRequest, RequestError } from "./client";

export type EngagementTarget = { kind: "plugin" | "comment"; id: string; userId: string };

export function engagementKeys(kind: EngagementTarget["kind"], id: string, userId?: string) {
  return { counts: ["engagement", kind, id], mine: ["private", userId, "liked", kind, id] };
}

export async function refreshEngagement(client: QueryClient, { kind, id, userId }: EngagementTarget) {
  const keys = engagementKeys(kind, id, userId);
  await Promise.all(Object.values(keys).map(async queryKey => {
    const filter = { queryKey, exact: true };
    await client.cancelQueries(filter);
    await client.invalidateQueries(filter);
  }));
}

type Item = { id: string; signal: AbortSignal; resolve: (value: Engagement) => void; reject: (error: unknown) => void };
const pending = new Map<string, Item[]>();

// One render may mount an entire page of comment buttons. Only uncached IDs reach this queue.
export function readCommentEngagement(id: string, userId: string | undefined, signal: AbortSignal) {
  const scope = userId ?? "public";
  return new Promise<Engagement>((resolve, reject) => {
    const item = { id, signal, resolve, reject };
    const queue = pending.get(scope);
    if (queue) { queue.push(item); return; }
    const batch = [item];
    pending.set(scope, batch);
    setTimeout(() => {
      pending.delete(scope);
      const items = batch.filter(entry => !entry.signal.aborted);
      for (const entry of batch) if (entry.signal.aborted) entry.reject(entry.signal.reason);
      const endpoint = new URL("/api/comments/engagement", location.origin);
      const limit = Math.min(commentOwnershipIdLimit, Math.max(1, Math.floor((communityRequestUrlLimit - endpoint.href.length) / 45)));
      for (let i = 0; i < items.length; i += limit) void fetchBatch(endpoint, userId, items.slice(i, i + limit));
    }, 0);
  });
}

async function fetchBatch(endpoint: URL, userId: string | undefined, items: Item[]) {
  const params = new URLSearchParams();
  for (const { id } of items) params.append("comment", id);
  try {
    const rows = await communityRequest<Record<string, Engagement>>(endpoint.pathname + "?" + params, userId
      ? { headers: { "X-Account-Id": userId } } : { credentials: "omit" });
    for (const entry of items) {
      if (entry.signal.aborted) entry.reject(entry.signal.reason);
      else if (rows[entry.id]) entry.resolve(rows[entry.id]);
      else entry.reject(new RequestError(404, "NOT_FOUND", 0));
    }
  } catch (error) {
    for (const entry of items) entry.reject(error);
  }
}
