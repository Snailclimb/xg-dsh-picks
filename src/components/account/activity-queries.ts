import { infiniteQueryOptions, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import type { Category } from "@/data/catalog-types";
import type { ActivityPage, ActivityRow } from "@/lib/community";
import { communityRequest } from "../community/client";

export type ActivityTab = "favorites" | "ratings" | "comments";
export type HistoryTab = Exclude<ActivityTab, "favorites">;
type PluginSummary = { id: string; name: string; category: Category; summary: string; repositoryUrl: string };
type Row = ActivityRow & { plugin: PluginSummary };
export type AccountActivityPage = Omit<ActivityPage, "rows"> & { rows: Row[] };

export const activityKey = (userId: string) => ["private", userId, "activity"] as const;

function combinePages({ pages }: InfiniteData<AccountActivityPage>): AccountActivityPage {
  const rows = new Map<string, Row>();
  for (const page of pages) {
    for (const row of page.rows) {
      const id = row.kind === "comment" ? row.id : row.pluginId;
      if (!rows.has(id)) rows.set(id, row);
    }
  }
  return { rows: [...rows.values()], nextCursor: pages.at(-1)!.nextCursor };
}

export function activityPages(userId: string, tab: ActivityTab) {
  return infiniteQueryOptions({
    queryKey: [...activityKey(userId), tab],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ tab });
      if (pageParam) params.set("cursor", pageParam);
      return communityRequest<AccountActivityPage>("/api/account/activity?" + params, { signal, headers: { "X-Account-Id": userId } });
    },
    getNextPageParam: page => page.nextCursor,
    select: combinePages,
    staleTime: 60_000,
    retry: false,
  });
}

export async function refreshActivity(client: QueryClient, userId: string, tab: ActivityTab) {
  const filter = { queryKey: [...activityKey(userId), tab], exact: true };
  await client.cancelQueries(filter);
  await client.invalidateQueries(filter);
}
