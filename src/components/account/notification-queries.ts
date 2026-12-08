import { queryOptions, type QueryClient, type QueryFilters } from "@tanstack/react-query";
import type { NotificationGroup, NotificationPage } from "@/lib/notifications";
import { communityRequest } from "../community/client";

export const notificationKey = (userId: string) => ["private", userId, "notifications"] as const;

export function notificationPage(userId: string, cursor: string | null, group: NotificationGroup = "all") {
  const params = new URLSearchParams();
  if (cursor) params.set("cursor", cursor);
  if (group !== "all") params.set("group", group);
  return queryOptions({
    queryKey: [...notificationKey(userId), group, cursor] as const,
    queryFn: ({ signal }) => communityRequest<NotificationPage>("/api/account/notifications" +
      (params.size ? "?" + params : ""), { signal, headers: { "X-Account-Id": userId } }),
    staleTime: 60_000,
    retry: false,
  });
}

// Always follow the server's current cursors, including when a new reply shifts page boundaries.
export function notificationCursors(client: QueryClient, userId: string, depth: number, cachedOnly = false, group: NotificationGroup = "all") {
  const cursors: (string | null)[] = [null];
  while (cursors.length < depth) {
    const page = client.getQueryData(notificationPage(userId, cursors.at(-1)!, group).queryKey);
    if (!page?.nextCursor || (cachedOnly && !client.getQueryData(notificationPage(userId, page.nextCursor, group).queryKey))) break;
    cursors.push(page.nextCursor);
  }
  return cursors;
}

export async function refreshNotifications(client: QueryClient, userId: string, readIds?: string[]) {
  const queryKey = notificationKey(userId);
  const filter: QueryFilters = { queryKey };
  if (readIds) {
    // A request started before the receipt was written could still return unread rows.
    const pending = new Set(client.getQueryCache().findAll({ queryKey, fetchStatus: "fetching" }).map(query => query.queryHash));
    filter.predicate = query => query.queryKey.at(-1) === null || pending.has(query.queryHash);
  }
  await client.cancelQueries(filter);
  if (readIds?.length) {
    const ids = new Set(readIds);
    for (const [key, page] of client.getQueriesData<NotificationPage>({ queryKey })) {
      if (page?.rows.some(row => !row.read && ids.has(row.id))) {
        client.setQueryData(key, { ...page, rows: page.rows.map(row => ids.has(row.id) ? { ...row, read: true } : row) });
      }
    }
  }
  // The first page always supplies the authoritative unread total for the badge and inbox.
  await client.invalidateQueries(filter);
}
