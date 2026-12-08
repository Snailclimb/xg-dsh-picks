"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, type ReactNode } from "react";
import type { Comment, CommentThread, ReplyPage } from "@/lib/community";
import { communityRequest } from "./client";

type Props = {
  pluginId: string;
  thread: CommentThread;
  onLoaded: (comments: Comment[]) => void;
  children: (replies: Comment[], hasMore: boolean, loadMore: () => Promise<void>) => ReactNode;
};

export function ThreadReplies({ pluginId, thread, onLoaded, children }: Props) {
  const query = useInfiniteQuery({
    queryKey: ["discussion-replies", pluginId, thread.id],
    staleTime: 30_000, retry: false, refetchOnWindowFocus: false,
    gcTime: 0,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => communityRequest<ReplyPage>("/api/comments/" + thread.id + "/replies?" +
      (pageParam ? "cursor=" + encodeURIComponent(pageParam) : "includePreview=1"), { signal }),
    getNextPageParam: page => page.nextCursor,
    // Collapsed threads already have a preview in the public feed.
    enabled: query => Boolean(query.state.data),
  });
  const pages = query.data?.pages;
  useEffect(() => {
    if (pages) onLoaded(pages.flatMap(page => page.replies));
  }, [pages, onLoaded]);

  const replies = pages
    ? [...new Map(pages.flatMap(page => page.replies.map(reply => [reply.id, reply] as const))).values()]
    : thread.replies;
  return children(replies, pages ? query.hasNextPage : Boolean(thread.nextReplyCursor), async () => {
    await query.fetchNextPage({ throwOnError: true });
  });
}
