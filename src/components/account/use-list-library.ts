"use client";

import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ListLibrary, PluginList } from "@/lib/plugin-lists";
import { communityRequest } from "../community/client";
import { favoritesChangedEvent, listsChangedEvent, useAccount } from "./session";

export const listEndpoint = "/api/account/lists";

export function useListLibrary(userId: string) {
  const client = useQueryClient();
  const { notifyListChange } = useAccount();
  const query = useQuery({
    queryKey: ["private", userId, "list-library"],
    queryFn: async ({ queryKey, signal }) => {
      const data = await communityRequest<ListLibrary>(listEndpoint, { headers: { "X-Account-Id": userId }, signal });
      // An open draft can still reference a plugin removed from favorites in another tab.
      const previous = client.getQueryData<ListLibrary>(queryKey);
      return { ...data, names: { ...previous?.names, ...data.names } };
    },
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: true,
  });
  useEffect(() => {
    async function sync() {
      const filter = { queryKey: ["private", userId, "list-library"], exact: true };
      await client.cancelQueries(filter);
      await client.invalidateQueries(filter);
    }
    window.addEventListener(listsChangedEvent, sync);
    window.addEventListener(favoritesChangedEvent, sync);
    return () => {
      window.removeEventListener(listsChangedEvent, sync);
      window.removeEventListener(favoritesChangedEvent, sync);
    };
  }, [client, userId]);
  function applyWrite(id: string, updated?: PluginList) {
    notifyListChange();
    client.setQueryData<ListLibrary>(["private", userId, "list-library"], current => {
      if (!current) return current;
      const others = current.lists.filter(list => list.id !== id);
      return { ...current, lists: updated ? [updated, ...others] : others };
    });
  }
  return { data: query.data, error: query.error, refetch: query.refetch, applyWrite };
}
