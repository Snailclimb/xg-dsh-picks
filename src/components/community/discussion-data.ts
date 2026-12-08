"use client";

import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { commentOwnershipIdLimit, communityRequestUrlLimit, type Comment, type CommunityFeed, type CommunityMe, type LocatedDiscussion } from "@/lib/community";
import { communityRequest, RequestError } from "./client";

export const discussionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Located = { id: string; data: LocatedDiscussion };

function subscribeLocation(update: () => void) {
  window.addEventListener("popstate", update);
  return () => window.removeEventListener("popstate", update);
}

function combineFeed({ pages }: InfiniteData<CommunityFeed>): CommunityFeed {
  const threads = new Map(pages.flatMap(page => page.comments.map(thread => [thread.id, thread] as const)));
  return { ...pages[0], comments: [...threads.values()], nextCursor: pages.at(-1)!.nextCursor };
}

export function usePublicDiscussions(pluginId: string) {
  const endpoint = "/api/plugins/" + encodeURIComponent(pluginId);
  const client = useQueryClient();
  const query = useInfiniteQuery({
    queryKey: ["discussion", pluginId],
    staleTime: 30_000, retry: false, refetchOnWindowFocus: false,
    gcTime: 0,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => communityRequest<CommunityFeed>(endpoint + "/community" +
      (pageParam ? "?cursor=" + encodeURIComponent(pageParam) : ""), { signal }),
    getNextPageParam: page => page.nextCursor,
    select: combineFeed,
  });
  const search = useSyncExternalStore(subscribeLocation, () => window.location.search, () => "");
  const params = new URLSearchParams(search);
  const id = params.get("discussion") ?? "";
  const reply = params.get("reply");
  const target = useQuery({
    queryKey: ["discussion-located", pluginId, id], enabled: discussionIdPattern.test(id), retry: false,
    gcTime: 60_000, refetchOnMount: "always", refetchOnWindowFocus: "always",
    queryFn: async ({ signal }) => {
      const data = await communityRequest<LocatedDiscussion & { pluginId: string }>("/api/comments/" + id + "/discussion", { signal });
      if (data.pluginId !== pluginId) throw new RequestError(404, "NOT_FOUND", 0);
      return { id, data };
    },
  });
  // Revalidate cached deep links on entry. Once verified on this visit, keep the
  // thread mounted through background reads so its replies and scroll anchor survive.
  const located = target.isFetchedAfterMount && target.isSuccess ? target.data : undefined;
  const initialReply = located && reply ? [located.data.thread, ...located.data.thread.replies, located.data.target]
    .find((item): item is Comment => item?.id === reply && item.status === "visible") : undefined;
  const [reading, setReading] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReading(true), 300);
    return () => clearTimeout(timer);
  }, []);
  async function loadMore() {
    await query.fetchNextPage({ throwOnError: true });
  }

  async function refresh() {
    const { data } = await query.refetch({ throwOnError: true });
    const visibleRoots = new Set(data?.comments.map(thread => thread.id));
    if (discussionIdPattern.test(id)) {
      const result = await target.refetch();
      if (result.isSuccess) visibleRoots.add(result.data.data.thread.id);
      else if (!(result.error instanceof RequestError && result.error.status === 404)) throw result.error;
    }
    await client.refetchQueries({
      queryKey: ["discussion-replies", pluginId], type: "active",
      predicate: query => visibleRoots.has(String(query.queryKey[2])),
    }, { throwOnError: true });
  }

  return { feed: query.data, located, initialReply, unavailableId: located ? undefined : id,
    recheckingId: located && target.isFetching ? id : undefined, readFailed: query.isError, locateFailed: target.isError,
    reading: reading && query.isPending, loadMore, refresh };
}

function ownershipIds(feed: CommunityFeed, additionalIds: ReadonlySet<string>, located?: Located) {
  const pinned = located?.data.thread;
  const threads = pinned ? [pinned, ...feed.comments.filter(thread => thread.id !== pinned.id)] : feed.comments;
  const ids = new Set(threads.flatMap(thread => [thread.id, ...thread.replies.map(item => item.id)]));
  for (const id of additionalIds) ids.add(id);
  if (located?.data.target) ids.add(located.data.target.id);
  return [...ids].sort().join(",");
}

export function* discussionOwnershipBatches(endpoint: string, origin: string, ids: readonly string[]) {
  const base = new URL(endpoint + "/me", origin).href;
  let url = base;
  let batch: string[] = [];
  for (const id of ids) {
    const param = new URLSearchParams({ comment: id }).toString();
    if (batch.length && (batch.length >= commentOwnershipIdLimit ||
        url.length + 1 + param.length > communityRequestUrlLimit)) {
      yield { url, ids: batch };
      url = base;
      batch = [];
    }
    url += (batch.length ? "&" : "?") + param;
    batch.push(id);
  }
  yield { url, ids: batch };
}

export function useDiscussionOwnership(endpoint: string, owner: string | undefined, feed: CommunityFeed | undefined,
  located: Located | undefined, additionalIds: ReadonlySet<string>, refreshSession: () => Promise<void>) {
  const client = useQueryClient();
  const [myRating, updateRating] = useState<number | null>();
  const [owned, setOwned] = useState<Set<string>>(new Set());
  const [ownershipFailed, setOwnershipFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const checked = useRef(new Set<string>());
  const hasRating = useRef(false);
  const ratingVersion = useRef(0);
  function setRating(value: number | null) {
    ratingVersion.current++;
    updateRating(value);
  }
  const key = feed ? ownershipIds(feed, additionalIds, located) : undefined;

  useEffect(() => {
    if (!owner || key === undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    void Promise.resolve().then(async () => {
      if (signal.aborted) return;
      const ids = key ? key.split(",").filter(id => !checked.current.has(id)) : [];
      if (hasRating.current && !ids.length) return;
      setOwnershipFailed(false);
      try {
        for (const batch of discussionOwnershipBatches(endpoint, window.location.origin, ids)) {
          const version = ratingVersion.current;
          const me: CommunityMe = await client.fetchQuery({
            queryKey: ["private", owner, "discussion-me", batch.url], staleTime: 0, retry: false,
            queryFn: ({ signal: querySignal }) => communityRequest<CommunityMe>(batch.url, {
              signal: AbortSignal.any([signal, querySignal]), headers: { "X-Account-Id": owner },
            }),
          });
          if (signal.aborted) return;
          if (me.viewer?.id !== owner) throw new RequestError(409, "ACCOUNT_CHANGED", 0);
          hasRating.current = true;
          if (version === ratingVersion.current) updateRating(me.rating);
          for (const id of batch.ids) checked.current.add(id);
          setOwned(previous => new Set([...previous, ...me.ownedCommentIds]));
        }
      } catch (error) {
        if (signal.aborted) return;
        setOwnershipFailed(true);
        if (error instanceof RequestError && [401, 409].includes(error.status)) void refreshSession();
      }
    });
    return () => controller.abort();
  }, [client, endpoint, owner, key, refreshSession, attempt]);

  return { myRating, setRating, owned, ownershipFailed, retryOwnership: () => setAttempt(previous => previous + 1) };
}
