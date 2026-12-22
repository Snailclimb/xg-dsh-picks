"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { accountTabs, type AccountTab } from "@/lib/community";
import { AccountNotifications } from "./notifications";
import { AccountLists } from "./plugin-lists";
import { ImportFavorites } from "./import-favorites";
import { AccountContributions } from "./contributions";
import { LoginMethods } from "./login-methods";
import { messageFor, RequestError } from "../community/client";
import { Button } from "../ui/button";
import { StateIcon } from "../ui/state-icon";
import RotateCw from "kubai-icons-react/icons/rotate-cw";
import { useFavoriteAction } from "./favorite";
import { accountTab, useAccount } from "./session";
import { LoginButton } from "./login-dialog";
import { withWaitingFeedback } from "@/lib/waiting-feedback";
import { PluginIcon } from "../plugin-icon";
import BookmarkCheck from "kubai-icons-react/icons/bookmark-check";
import Bell from "kubai-icons-react/icons/bell";
import Bookmark from "kubai-icons-react/icons/bookmark";
import Star from "kubai-icons-react/icons/star";
import MessageCircle from "kubai-icons-react/icons/message-circle";
import FileUp from "kubai-icons-react/icons/file-up";
import UserRound from "kubai-icons-react/icons/user-round";
import Compass from "kubai-icons-react/icons/compass";
import ArrowRight from "kubai-icons-react/icons/arrow-right";
import { activityPages, type AccountActivityPage, type ActivityTab } from "./activity-queries";

const labels: Record<AccountTab, string> = {
  notifications: "消息", favorites: "我的收藏", ratings: "我的评分", comments: "我的评论", contributions: "我的贡献", profile: "账号",
};
const tabIcons = { notifications: Bell, favorites: Bookmark, ratings: Star, comments: MessageCircle, contributions: FileUp, profile: UserRound };
const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Shanghai" });

const guestHints: Record<AccountTab, string> = {
  notifications: "登录后查看收藏插件的新评论，以及你收到的回复和赞。",
  favorites: "登录后查看和管理你收藏的插件与清单。",
  ratings: "登录后查看你对插件留下的评分记录。",
  comments: "登录后查看你参与过的插件讨论和回复。",
  contributions: "登录后查看你的贡献等级和采纳记录。",
  profile: "登录后管理个人资料和已绑定的登录方式。",
};

export function AccountPage({ knownPlugins }: { knownPlugins: Record<string, string> }) {
  const params = useSearchParams();
  const tab = accountTab(params.toString());
  const { session, refresh } = useAccount();
  const tabsRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const active = tabsRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!active) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    active.scrollIntoView({ block: "nearest", inline: "center", behavior: reduced ? "auto" : "smooth" });
  }, [tab]);

  return <>
    <div className="account-tabs-wrap">
      <nav ref={tabsRef} className="account-tabs" aria-label="个人中心">
        {accountTabs.map(item => { const Icon = tabIcons[item]; return <Link key={item} href={"/account?tab=" + item} aria-current={tab === item ? "page" : undefined}><Icon size={16} variant="color" trigger="parent" aria-hidden="true" />{labels[item]}</Link>; })}
      </nav>
    </div>
    {session.status === "loading" ? <p className="state-inline" role="status"><StateIcon kind="loading" />正在读取账户状态…</p>
      : session.status === "failed" ? <div className="state-problem"><p role="alert"><StateIcon kind="error" />无法读取账户状态。</p><Button variant="outline" onClick={refresh}><RotateCw size={16} variant="soft" trigger="none" aria-hidden="true" />重试</Button></div>
      : session.data.viewer ? tab === "notifications"
        ? <AccountNotifications key={session.data.viewer.id} userId={session.data.viewer.id} />
        : tab === "contributions"
        ? <AccountContributions key={session.data.viewer.id} id={session.data.viewer.id} level={session.data.viewer.contributionLevel ?? 1} />
        : tab === "profile" ? <LoginMethods key={session.data.viewer.id} viewer={session.data.viewer} />
        : tab === "favorites" ? <AccountFavorites key={session.data.viewer.id} userId={session.data.viewer.id} knownPlugins={knownPlugins} />
        : <AccountContent key={session.data.viewer.id + ":" + tab} userId={session.data.viewer.id} tab={tab} />
      : <div className="account-empty">
        <p>{session.data.loginAvailable ? guestHints[tab] : "登录暂不可用。"}</p>
        {session.data.loginAvailable && <LoginButton destination={() => ({ kind: "account", tab })} loginAvailable>登录</LoginButton>}
      </div>}
  </>;
}

function AccountFavorites({ userId, knownPlugins }: { userId: string; knownPlugins: Record<string, string> }) {
  return <AccountContent userId={userId} tab="favorites">
      <AccountLists userId={userId} />
      <ImportFavorites knownPlugins={knownPlugins} />
  </AccountContent>;
}

function AccountContent({ userId, tab, children }: { userId: string; tab: ActivityTab; children?: ReactNode }) {
  const { refresh } = useAccount();
  const [waiting, setWaiting] = useState(false);
  const query = useInfiniteQuery(activityPages(userId, tab));

  useEffect(() => {
    if (query.error instanceof RequestError && [401, 409].includes(query.error.status)) void refresh();
  }, [query.error, refresh]);

  async function load(more: boolean) {
    try {
      await withWaitingFeedback(() => more ? query.fetchNextPage() : query.refetch(), () => setWaiting(true));
    } finally {
      setWaiting(false);
    }
  }

  return <ActivityList tab={tab} page={query.data} busy={query.isFetching || waiting} waiting={waiting}
    problem={query.error ? messageFor(query.error) : ""} onRetry={() => load(query.isFetchNextPageError)} onMore={() => load(true)}>
    {children}
  </ActivityList>;
}

type ActivityListProps = {
  tab: ActivityTab;
  page?: AccountActivityPage;
  problem: string;
  busy: boolean;
  waiting: boolean;
  onRetry: () => void;
  onMore: () => void;
  children?: ReactNode;
};

function ActivityList({ tab, page, problem, busy, waiting, onRetry, onMore, children }: ActivityListProps) {
  const { favoriteIds } = useAccount();
  const favorite = useFavoriteAction();

  const nextCursor = page?.nextCursor;
  const rows = page?.rows.filter(row => row.kind !== "favorite" || favoriteIds.has(row.pluginId));
  return <section aria-label={labels[tab]} className="account-activity">
    <div className="account-section-heading"><div><h2>{labels[tab]}</h2><p>{tab === "favorites" ? "收藏的插件和它们的最新动态。" : tab === "ratings" ? "你对使用过的插件留下的评分。" : "你参与过的插件讨论。"}</p></div></div>
    {children}
    {problem && <div className="state-problem">
      <p role="alert"><StateIcon kind="error" />{problem}</p>
      <Button variant="outline" disabled={busy} waiting={waiting} onClick={onRetry}><RotateCw size={16} variant="soft" trigger="none" aria-hidden="true" />重试</Button>
    </div>}
    {!page && !problem && <p className="state-inline" role="status"><StateIcon kind="loading" />正在加载…</p>}
    {rows && !rows.length && !page?.nextCursor && <div className="account-activity-empty">
      <StateIcon kind="empty" />
      <p>{tab === "favorites" ? "暂无收藏" : tab === "ratings" ? "暂无评分" : "暂无评论"}</p>
      <p>{tab === "favorites" ? "浏览插件并收藏感兴趣的内容。" : tab === "ratings" ? "使用插件后，可以在详情页评分。" : "在插件详情页分享使用体验。"}</p>
      <Button asChild variant="outline"><Link href="/#plugins"><Compass size={16} variant="soft" trigger="none" aria-hidden="true" />浏览插件</Link></Button>
    </div>}
    {favorite.problem && <div className="favorite-problem"><p role="alert">{favorite.problem}</p><Button variant="link" onClick={favorite.retry}>重试保存</Button></div>}
    {rows && <div className={tab === "comments" ? "account-comments-list" : "account-favorites-grid"}>{rows.map(row => {
      const base = "/plugins/" + row.pluginId;
      const visible = row.kind === "comment" && row.status === "visible";
      const href = row.kind === "rating" ? base + "#reviews" : visible ? base + "?discussion=" + row.id + "#comments" : base;
      if (row.kind === "comment") return <article key={row.id} className="account-comment-card" data-category={row.plugin.category}>
        <PluginIcon id={row.plugin.id} category={row.plugin.category} repositoryUrl={row.plugin.repositoryUrl} />
        <div className="account-comment-main">
          <div className="account-comment-meta"><span className="account-comment-plugin">{row.plugin.name}</span><time dateTime={row.createdAt}>{date.format(new Date(row.createdAt))}</time></div>
          {row.rootId && <p className="account-reply-context">回复 {row.replyTo ?? "原评论"}</p>}
          {row.status === "pending" && <p className="account-comment-text">待审核</p>}
          {row.status === "rejected" && <p className="account-comment-text">审核未通过</p>}
          {row.status !== "pending" && row.status !== "rejected" && (
            <p className="account-comment-text">{row.summary ?? (row.status === "deleted" ? "评论已删除" : "评论不可见")}</p>
          )}
          <Link className="account-comment-link" href={href} aria-label={`${visible ? "查看" : "查看插件"} ${row.plugin.name}${visible ? "的讨论" : ""}`}>{visible ? "查看讨论" : "查看插件"}<ArrowRight size={16} variant="soft" trigger="none" aria-hidden="true" /></Link>
        </div>
      </article>;
      if (row.kind === "rating") return <article key={row.pluginId} className="account-rating-card" data-category={row.plugin.category}>
        <div className="account-rating-header"><PluginIcon id={row.plugin.id} category={row.plugin.category} repositoryUrl={row.plugin.repositoryUrl} /><span className="account-rating-plugin">{row.plugin.name}</span></div>
        <div className="account-rating-detail"><span className="account-rating-label">我的评分</span><p className="account-rating" aria-label={`${row.value}，满分 5 星`}><span aria-hidden="true">{"★".repeat(row.value)}<span>{"★".repeat(5 - row.value)}</span></span><strong>{row.value}</strong><span className="account-rating-total">/ 5</span></p></div>
        <div className="account-rating-footer"><time dateTime={row.createdAt}>更新于 {date.format(new Date(row.createdAt))}</time><Link className="account-rating-link" href={href} aria-label={`查看 ${row.plugin.name} 的评分`}>查看评分<ArrowRight size={16} variant="soft" trigger="none" aria-hidden="true" /></Link></div>
      </article>;
      return <article key={row.pluginId} className="account-favorite-card" data-category={row.plugin.category}>
        <div className="account-favorite-top">
          <PluginIcon id={row.plugin.id} category={row.plugin.category} repositoryUrl={row.plugin.repositoryUrl} />
          <h3><Link href={href}>{row.plugin.name}</Link></h3>
          <Button className="account-favorite-remove" variant="ghost" size="icon" disabled={!favorite.ready} aria-label={`取消收藏 ${row.plugin.name}`} title="取消收藏" onClick={() => favorite.setFavorite(row.pluginId, false)}><BookmarkCheck size={20} variant="soft" trigger="none" aria-hidden="true" /></Button>
        </div>
        <p className="account-favorite-summary">{row.plugin.summary}</p>
        <time dateTime={row.createdAt}>收藏于 {date.format(new Date(row.createdAt))}</time>
      </article>;
    })}</div>}
    {nextCursor && <Button variant="outline" disabled={busy} waiting={waiting} onClick={onMore}>加载更多</Button>}
  </section>;
}
