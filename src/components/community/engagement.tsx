"use client";

import { useEffect, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { engagementKeys, readCommentEngagement, type EngagementTarget } from "./engagement-queries";
import ThumbsUp from "kubai-icons-react/icons/thumbs-up";
import Eye from "kubai-icons-react/icons/eye";
import type { Engagement } from "@/lib/notifications";
import { useAccount } from "../account/session";
import { Button } from "../ui/button";
import { communityRequest, messageFor } from "./client";

type EngagementProps = {
  id: string;
  kind?: "plugin" | "comment";
  onLogin?: () => void;
  layout?: (control: ReactNode, views: ReactNode) => ReactNode;
};

// The server counts each visitor (or account) once per plugin per UTC day.
const visits = new Set<string>();
let visitDay = "";

export function EngagementControl({ id, kind = "plugin", onLogin, layout }: EngagementProps) {
  const { session, notifyEngagement } = useAccount();
  const viewer = session.status === "ready" ? session.data.viewer : null;
  const userId = viewer?.id;
  const client = useQueryClient();
  const url = `/api/${kind === "plugin" ? "plugins" : "comments"}/${id}/engagement`;
  const { counts: countsKey, mine: mineKey } = engagementKeys(kind, id, userId);
  const read = (signal: AbortSignal, owner?: string) => kind === "comment" ? readCommentEngagement(id, owner, signal)
    : communityRequest<Engagement>(url, { signal, ...(owner ? { headers: { "X-Account-Id": owner } } : { credentials: "omit" }) });
  const counts = useQuery({ queryKey: countsKey, staleTime: 30_000, retry: false,
    queryFn: async ({ signal }) => { const { likes, views } = await read(signal); return { likes, views }; } });
  const mine = useQuery({ queryKey: mineKey, enabled: Boolean(userId), staleTime: 30_000, retry: false,
    queryFn: async ({ signal }) => (await read(signal, userId)).liked });
  useEffect(() => {
    if (kind !== "plugin" || session.status !== "ready") return;
    const day = new Date().toISOString().slice(0,10);
    if (day !== visitDay) { visits.clear(); visitDay = day; }
    const visit = JSON.stringify([userId ?? null,id]);
    if (visits.has(visit)) return;
    visits.add(visit);
    let visitor: string;
    try { visitor = localStorage.getItem("community-visitor") || crypto.randomUUID(); localStorage.setItem("community-visitor", visitor); }
    catch { visitor = crypto.randomUUID(); }
    void communityRequest(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ visitor }) })
      .then(() => client.invalidateQueries({ queryKey: ["engagement", kind, id] })).catch(() => visits.delete(visit));
  }, [client, id, kind, session.status, url, userId]);
  const write = useMutation({
    mutationFn: ({ liked, userId }: EngagementTarget & { liked: boolean }) => communityRequest<Engagement>(url, { method: "PUT",
      headers: { "Content-Type": "application/json", "X-Account-Id": userId }, body: JSON.stringify({ liked }) }),
    onSuccess: async (result, { kind, id, userId }) => {
      notifyEngagement(kind, id, userId);
      const { counts, mine } = engagementKeys(kind, id, userId);
      await Promise.all([client.cancelQueries({ queryKey: counts }), client.cancelQueries({ queryKey: mine })]);
      client.setQueryData(counts, { likes: result.likes, views: result.views });
      // A sign-out removes the owner's cache. A late response must not recreate it.
      client.setQueriesData({ queryKey: mine, exact: true }, result.liked);
    },
  });
  const busy = write.isPending;
  const data = counts.data && (!userId || mine.data !== undefined) ? { ...counts.data, liked: Boolean(userId && mine.data) } : undefined;
  const error = counts.error ?? mine.error ?? write.error;
  const problem = error && messageFor(error);
  function toggle() {
    if (!userId) return onLogin?.();
    if (data && !busy) write.mutate({ kind, id, userId, liked: !data.liked });
  }
  function retry() {
    write.reset();
    void counts.refetch();
    if (userId) void mine.refetch();
  }
  const control = <span className={`engagement-control${kind === "plugin" ? " plugin-engagement" : ""}`}>
    <Button variant={kind === "plugin" ? "ghost" : "link"} className={kind === "comment" ? "comment-like-action" : "plugin-like-action"} aria-pressed={data?.liked ?? false} disabled={busy || !data || (!userId && !onLogin)} onClick={toggle}>
      <ThumbsUp size={kind === "plugin" ? 18 : 16} variant={data?.liked ? "color" : "soft"} trigger="parent" aria-hidden="true" />
      {data?.liked ? "已赞" : "点赞"}{data && (kind === "comment" || data.likes > 0) ? ` ${data.likes}` : ""}
    </Button>
    {problem && <span role="alert">{problem}<Button variant="link" onClick={retry}>重试</Button></span>}
  </span>;
  if (!layout) return control;
  const views = data && <span className="plugin-view-count" title="同一访客每天计一次，非独立访客总数"><Eye size={15} variant="soft" trigger="none" aria-hidden="true" />{data.views} 次阅读</span>;
  return layout(control, views);
}
