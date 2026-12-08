"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { Comment, CommunityFeed, LoginDestination } from "@/lib/community";
import { loginFailureText } from "@/lib/community";
import { withWaitingFeedback } from "@/lib/waiting-feedback";
import { accountMutation, useAccount } from "../account/session";
import { useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { ThreadReplies } from "./thread-replies";
import { LoginDialog } from "../account/login-dialog";
import { Button } from "../ui/button";
import { StateIcon } from "../ui/state-icon";
import RotateCw from "kubai-icons-react/icons/rotate-cw";
import { useFeedbackToast } from "../ui/feedback-toast";
import { communityRequest, messageFor, RequestError } from "./client";
import { CommentForm, emptyDraft, type Draft } from "./comment-form";
import { CommentItem } from "./comment-item";
import { useDiscussionOwnership, usePublicDiscussions } from "./discussion-data";
import { recoverDraft, useDraft } from "./draft";
import { RatingEditor } from "./rating-form";
import { RatingStatus } from "../plugin-status";

type Section = "reviews" | "comments";
type Action = "load" | "sign-in" | "rate" | "unrate" | "post" | "edit" | "delete" | "report" | "refresh" | "more" | "replies";
type Operation = { section: Section; action: Action; target?: string };
type Problem = Operation & { text: string };

const CommunityLayout = createContext<{ rating: ReactNode; comments: ReactNode } | null>(null);

export function CommunityRatingSlot() {
  return useContext(CommunityLayout)?.rating;
}

export function CommunityCommentsSlot() {
  return useContext(CommunityLayout)?.comments;
}

type CommunityProps = { pluginId: string; children: ReactNode; beforeComments?: ReactNode; ratingLabel?: string };

export function Community(props: CommunityProps) {
  return <PluginCommunity key={props.pluginId} {...props} />;
}

function PluginCommunity({ pluginId, children, beforeComments, ratingLabel }: CommunityProps) {
  const { session, refresh } = useAccount();
  const data = session.status === "ready" ? session.data : undefined;
  const owner = data?.viewer?.id;
  const discussions = usePublicDiscussions(pluginId);
  return <Discussions key={owner ?? session.status} pluginId={pluginId} owner={owner} discussions={discussions}
    loginAvailable={data?.loginAvailable ?? false} sessionFailed={session.status === "failed"} sessionLoading={session.status === "loading"}
    refreshSession={refresh} beforeComments={beforeComments} ratingLabel={ratingLabel}>{children}</Discussions>;
}

function Discussions({ pluginId, owner, discussions, loginAvailable, sessionFailed, sessionLoading, refreshSession, children, beforeComments, ratingLabel }: {
  pluginId: string;
  owner?: string;
  discussions: ReturnType<typeof usePublicDiscussions>;
  loginAvailable: boolean;
  sessionFailed: boolean;
  sessionLoading: boolean;
  refreshSession: () => Promise<void>;
  children: ReactNode;
  beforeComments?: ReactNode;
  ratingLabel?: string;
}) {
  const { notifyActivityChange, notifyFeedbackChange, notifyDirectoryRating } = useAccount();
  const endpoint = "/api/plugins/" + encodeURIComponent(pluginId);
  const { feed, located, initialReply, unavailableId, recheckingId, readFailed, locateFailed, reading, loadMore, refresh: refreshDiscussion } = discussions;
  const client = useQueryClient();
  const [additionalIds, setAdditionalIds] = useState<Set<string>>(() => new Set());
  const rememberReplies = useCallback((items: Comment[]) => {
    setAdditionalIds(previous => items.every(item => previous.has(item.id)) ? previous :
      new Set([...previous, ...items.map(item => item.id)]));
  }, []);
  const { myRating, setRating, owned, ownershipFailed, retryOwnership } = useDiscussionOwnership(endpoint, owner, feed, located, additionalIds, refreshSession);
  const [problem, setProblem] = useState<Problem>();
  const [pending, setPending] = useState<Operation>();
  const [busy, setBusy] = useState(false);
  const busyGuard = useRef(false);
  const toast = useFeedbackToast();
  const [reply, setReply] = useState<Comment>();
  const [loginTarget, setLoginTarget] = useState<LoginDestination>();
  const [mounted, setMounted] = useState(false);
  const requestKeys = useRef(new Map<string, string>());

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      if (owner) {
        recoverDraft(pluginId, owner);
        if (initialReply) recoverDraft(pluginId, owner, initialReply.id);
      }
      setMounted(true);
      if (initialReply) setReply(initialReply);
    });
    return () => { cancelled = true; };
  }, [initialReply, owner, pluginId]);

  useEffect(() => {
    if (sessionLoading) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const url = new URL(window.location.href);
      if (url.searchParams.get("login") === "failed" && ["#reviews", "#comments"].includes(url.hash)) {
        setProblem({ section: url.hash === "#reviews" ? "reviews" : "comments", action: "sign-in",
          text: loginFailureText(url.searchParams.get("error"), "登录已取消或失败，请重试。") });
        for (const name of ["login", "error", "error_description"]) url.searchParams.delete(name);
        window.history.replaceState(null, "", url.pathname + url.search + url.hash);
      }
    });
    return () => { cancelled = true; };
  }, [sessionLoading]);

  const locatedId = located?.id;
  const locatedFocus = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!feed || !mounted || !locatedId || reply || locatedFocus.current === locatedId) return;
    const element = document.getElementById("comment-" + locatedId);
    if (element) {
      element.focus();
      locatedFocus.current = locatedId;
    }
  }, [feed, locatedId, mounted, reply]);

  const scrollAnchor = useRef<{ element: HTMLElement; top: number; scrollY: number } | undefined>(undefined);
  useLayoutEffect(() => {
    if (busy || !scrollAnchor.current) return;
    const { element, top, scrollY } = scrollAnchor.current;
    scrollAnchor.current = undefined;
    if (element.isConnected && window.scrollY === scrollY) window.scrollBy({ top: element.getBoundingClientRect().top - top, behavior: "instant" });
  }, [busy]);

  async function interact(operation: Operation, work: () => Promise<void>, options?: {
    success?: string; after?: () => void; reload?: boolean;
  }) {
    if (busyGuard.current) return false;
    busyGuard.current = true;
    setBusy(true);
    setProblem(undefined);
    try {
      await withWaitingFeedback(work, () => setPending(operation));
      setPending(undefined);
      options?.after?.();
      if (options?.success) toast(options.success);
      if (options?.reload) {
        try {
          const items = document.querySelectorAll<HTMLElement>("#comments [id^='comment-']");
          const anchor = Array.from(items).find(element => {
            const rect = element.getBoundingClientRect();
            return element.id !== "comment-" + operation.target && rect.bottom > 0 && rect.top < innerHeight;
          });
          if (anchor) scrollAnchor.current = { element: anchor, top: anchor.getBoundingClientRect().top, scrollY: window.scrollY };
          await refreshDiscussion();
        } catch {
          setProblem({ section: operation.section, action: "refresh", text: "操作已保存，暂时无法刷新。" });
        }
      }
      return true;
    } catch (error) {
      if (error instanceof RequestError && (error.status === 401 || error.code === "ACCOUNT_CHANGED")) void refreshSession();
      setProblem({ ...operation, text: messageFor(error) });
      return false;
    } finally {
      busyGuard.current = false;
      setBusy(false);
      setPending(undefined);
    }
  }

  function signIn(section: Section, target?: Comment) {
    setLoginTarget({
      kind: "plugin", pluginId, directory: window.location.search.slice(0, 1200), section,
      ...(target ? { discussion: target.id, reply: target.id } : {}),
    });
  }

  function post(draft: Draft, target?: Comment, after?: () => void) {
    if (!owner) return;
    const input = { ...draft, ...(target ? { replyToId: target.id } : {}) };
    const payload = JSON.stringify(input);
    const key = requestKeys.current.get(payload) ?? crypto.randomUUID();
    requestKeys.current.set(payload, key);
    if (requestKeys.current.size > 20) requestKeys.current.delete(requestKeys.current.keys().next().value!);
    void interact({ section: "comments", action: "post", target: target?.id }, async () => {
      await communityRequest(endpoint + "/comments", accountMutation("POST", owner, input, key));
      notifyActivityChange(owner, "comments");
    }, {
      success: target ? "回复已提交审核" : "评论已提交审核",
      after: () => {
        requestKeys.current.delete(payload);
        after?.();
        if (target) setReply(undefined);
      },
    });
  }

  function saveRating(value: number | null) {
    if (!owner) return;
    void interact({ section: "reviews", action: value === null ? "unrate" : "rate" }, async () => {
      const result = await communityRequest<{ summary: CommunityFeed["rating"] }>(endpoint + "/rating",
        value === null ? accountMutation("DELETE", owner) : accountMutation("PUT", owner, { value }));
      notifyActivityChange(owner, "ratings");
      if (window.location.pathname === "/plugins/" + encodeURIComponent(pluginId)) {
        const key = ["directory-ratings"];
        await client.cancelQueries({ queryKey: key });
        client.setQueryData<Record<string, CommunityFeed["rating"]>>(key, previous =>
          previous && { ...previous, [pluginId]: result.summary });
        void client.invalidateQueries({ queryKey: key });
        notifyDirectoryRating();
      }
      await client.cancelQueries({ queryKey: ["discussion", pluginId], exact: true });
      client.setQueryData<InfiniteData<CommunityFeed>>(["discussion", pluginId], current => current && ({
        ...current, pages: current.pages.map(page => ({ ...page, rating: result.summary })),
      }));
    }, { success: value === null ? "已撤销评分" : "评分已保存", after: () => setRating(value) });
  }

  function scrollToComments(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    document.getElementById("comments")?.scrollIntoView();
    window.history.replaceState(null, "", window.location.pathname + window.location.search + "#comments");
    document.getElementById("comments-title")?.focus({ preventScroll: true });
  }

  const waiting = (section: Section, action: Action, target?: string) => pending?.section === section && pending.action === action && pending.target === target;
  function status(section: Section, target?: string, action?: Action) {
    if (problem?.section !== section || (problem.target !== target && !(target === undefined && problem.action === "sign-in")) ||
        (action && problem.action !== action)) return null;
    if (!action && target === undefined && problem.action === "more") return null;
    return <div className="inline-problem">
      <p role="alert">{problem.text}</p>
      {problem.action === "refresh" && problem.text.startsWith("操作已保存") && <Button variant="link" disabled={busy} onClick={() => {
        void interact({ section, action: "refresh" }, refreshDiscussion);
      }}>重试刷新</Button>}
    </div>;
  }

  function renderComment(item: Comment) {
    const working = pending?.target === item.id ? pending.action : undefined;
    const itemProblem = problem?.target === item.id && problem.action !== "post" && problem.action !== "replies" ? problem.text : undefined;
    const request = (action: Action, path: string, method: string, body?: object, success?: string, reload = true) => {
      if (!owner) return Promise.resolve(false);
      return interact({ section: "comments", action, target: item.id }, async () => {
        await communityRequest(path, accountMutation(method, owner, body));
        notifyActivityChange(owner, "comments");
      }, { success, reload });
    };
    return <CommentItem key={item.id} comment={item} rechecking={item.id === recheckingId} own={Boolean(owner && owned.has(item.id))}
      signedIn={Boolean(owner)} busy={busy} waiting={working} problem={itemProblem}
      onReply={owner || loginAvailable ? () => setReply(item) : undefined}
      onEdit={(body, experience, revision) => request("edit", "/api/comments/" + item.id, "PATCH", { body, experience, revision }, "修改已提交审核")}
      onDelete={() => request("delete", "/api/comments/" + item.id, "DELETE", undefined, "评论已删除")}
      onReport={reason => {
        if (!owner) return Promise.resolve(false);
        return interact({ section: "comments", action: "report", target: item.id }, async () => {
          const result = await communityRequest<{ created: boolean }>("/api/comments/" + item.id + "/reports", accountMutation("POST", owner, { reason }));
          notifyFeedbackChange(owner);
          toast(result.created ? "举报已提交" : "你已举报过该评论，保留首次举报的原因。");
        });
      }}
      onLogin={loginAvailable ? () => signIn("comments") : undefined}
      onRefresh={() => { void interact({ section: "comments", action: "refresh", target: item.id }, refreshDiscussion); }} />;
  }

  const threads = feed?.comments ?? [];
  const displayed = located ? [located.data.thread, ...threads.filter(item => item.id !== located.data.thread.id)] : threads;

  const rating = <section id="reviews" aria-labelledby="reviews-title" className="detail-rating">
    <div className="detail-rating-head">
      <h2 id="reviews-title" className="detail-rating-label">{ratingLabel ?? "社区评分"}</h2>
      {(displayed.length > 0 || Boolean(feed?.visibleCount)) && <a className="detail-rating-comments" href="#comments" onClick={scrollToComments}>查看评论</a>}
    </div>
    <RatingStatus rating={feed?.rating ?? (readFailed ? "unavailable" : "loading")} detailed />
    <div className="detail-rating-editor">
      {!feed ? readFailed ? <div className="community-unavailable">
        <p role="status"><StateIcon kind="error" />评分暂不可用</p><Button variant="outline" disabled={busy} waiting={waiting("reviews", "load")} onClick={() => {
          void interact({ section: "reviews", action: "load" }, refreshDiscussion);
        }}><RotateCw size={16} variant="soft" trigger="none" aria-hidden="true" />重新加载</Button>
      </div> : <Placeholder reading={reading} /> : <>
        {!owner && <RatingEditor guest current={null} busy={busy || sessionLoading || sessionFailed}
          save={() => signIn("reviews")} />}
        {owner ? <>
          {myRating !== undefined && <RatingEditor current={myRating} busy={busy}
            waiting={waiting("reviews", "rate") ? "rate" : waiting("reviews", "unrate") ? "unrate" : undefined} save={saveRating} />}
          {ownershipFailed && <div className="inline-problem">
            <p role="alert">无法读取你的评分和评论状态。</p>
            <Button variant="link" disabled={busy} onClick={retryOwnership}>重试读取</Button>
          </div>}
        </> : sessionFailed && <Button variant="link" onClick={refreshSession}>重试登录状态</Button>}
      </>}
      {status("reviews")}
      <span className="sr-only" role="status">{reading ? "正在加载评分和评论" : ""}</span>
    </div>
  </section>;

  const comments = <>
    {beforeComments}
    <section id="comments" aria-labelledby="comments-title" className="community-section">
      <div className="community-heading">
        <div className="community-heading-title">
          <h2 id="comments-title" tabIndex={-1} className="section-title">评论</h2>
          {feed?.visibleCount ? <span className="comment-date">{feed.visibleCount} 条</span> : null}
        </div>
        {feed && !(owner && mounted) && loginAvailable && (
          <Button variant="outline" disabled={busy} onClick={() => signIn("comments")}>登录后评论</Button>
        )}
      </div>
      {!feed && !readFailed && <Placeholder reading={reading} />}
      {!feed && readFailed && <div className="community-unavailable">
        <p role="status"><StateIcon kind="error" />评论暂不可用。</p>
        <Button variant="outline" disabled={busy} waiting={waiting("comments", "load")} onClick={() => {
          void interact({ section: "comments", action: "load" }, refreshDiscussion);
        }}><RotateCw size={16} variant="soft" trigger="none" aria-hidden="true" />重新加载</Button>
      </div>}
      {feed && <>
        {owner && mounted && <Composer key={owner + ":root"} pluginId={pluginId} owner={owner} busy={busy}
          waiting={waiting("comments", "post")} submit={(draft, after) => post(draft, undefined, after)} />}
        {status("comments")}
        {locateFailed && <p className="inline-problem" role="alert">这条评论已不可用。</p>}
        {!displayed.length ? <p className="community-empty">还没有评论</p> : <div className="comment-list">
          {displayed.map(thread => <ThreadReplies key={thread.id} pluginId={pluginId} thread={thread} onLoaded={rememberReplies}>
            {(replies, hasMore, loadMore) => {
              const pinned = located?.data.thread.id === thread.id ? located.data.target : null;
              const rows = pinned && !replies.some(item => item.id === pinned.id)
                ? [...replies, pinned].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)) : replies;
              const active = reply && (reply.rootId ?? reply.id) === thread.id ? reply : undefined;
              return <section className="comment-thread" aria-label="评论讨论">
                {thread.status === "visible" && thread.id !== unavailableId ? renderComment(thread)
                  : <p id={"comment-" + thread.id} tabIndex={-1} className="comment-placeholder">{thread.status === "deleted" ? "评论已删除" : "评论不可见"}</p>}
                {(rows.length > 0 || active) && <div className="comment-replies">
                  {rows.filter(row => row.id !== unavailableId).map(renderComment)}
                  {hasMore && <Button variant="link" disabled={busy} waiting={waiting("comments", "replies", thread.id)}
                    onClick={() => void interact({ section: "comments", action: "replies", target: thread.id }, loadMore)}>更多回复（{thread.replyCount} 条）</Button>}
                  {status("comments", thread.id, "replies")}
                  {active && (owner || loginAvailable) && <div className="reply-composer">
                    <p className="reply-label">回复 {active.author.name}</p>
                    <Composer key={active.id} owner={owner ?? "anonymous"} pluginId={pluginId} target={active.id} busy={busy}
                      waiting={waiting("comments", owner ? "post" : "sign-in", active.id)} cancel={() => setReply(undefined)}
                      signIn={owner ? undefined : () => signIn("comments", active)}
                      submit={(draft, after) => post(draft, active, after)} />
                    {status("comments", active.id, "post")}
                    {status("comments", active.id, "sign-in")}
                  </div>}
                </div>}
              </section>;
            }}
          </ThreadReplies>)}
        </div>}
        {feed.nextCursor && <Button variant="outline" className="more-comments" disabled={busy} waiting={waiting("comments", "more")} onClick={() => {
          void interact({ section: "comments", action: "more" }, loadMore);
        }}>加载更多评论</Button>}
        {status("comments", undefined, "more")}
      </>}
    </section>
  </>;

  return <CommunityLayout.Provider value={{ rating, comments }}>
    {children}
    {loginTarget && <LoginDialog open onOpenChange={(open) => { if (!open) setLoginTarget(undefined); }}
      destination={loginTarget} loginAvailable={loginAvailable} />}
  </CommunityLayout.Provider>;
}

function Placeholder({ reading }: { reading: boolean }) {
  return <div className="community-placeholder" aria-busy="true">
    {reading && <><span className="skeleton-line" /><span className="skeleton-control" /></>}
  </div>;
}

function Composer({ owner, pluginId, target, busy, waiting, cancel, signIn, submit }: {
  owner: string; pluginId: string; target?: string; busy: boolean; waiting: boolean; cancel?: () => void;
  signIn?: () => void;
  submit: (draft: Draft, after: () => void) => void;
}) {
  const [draft, changeDraft] = useDraft(owner, pluginId, target);
  return <CommentForm draft={draft} setDraft={changeDraft} busy={busy} waiting={waiting} replying={Boolean(target)} cancel={cancel} signIn={signIn}
    submit={value => submit(value, () => changeDraft(emptyDraft))} />;
}
