"use client";

import { useState } from "react";
import Link from "next/link";
import ArrowRight from "kubai-icons-react/icons/arrow-right";
import type {
  PublicProfileActivityItem,
  PublicProfileActivityPage,
  PublicProfileFavoriteItem,
  PublicProfileFavoritePage,
  PublicProfileListSummary,
} from "@/lib/public-profile";
import { experienceLabels } from "@/lib/community";
import { contributionLabels } from "@/lib/contributions";
import { useAccount } from "./account/session";
import { communityRequest, messageFor, RequestError } from "./community/client";
import { PluginIcon } from "./plugin-icon";
import { Button } from "./ui/button";
import { useFeedbackToast } from "./ui/feedback-toast";

const activityTime = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Shanghai",
});

type ProfileTab = "activity" | "lists" | "favorites";

export function PublicProfileActions({
  publicId,
  className,
  actionBtnClassName,
}: {
  publicId: string;
  className?: string;
  actionBtnClassName?: string;
}) {
  const { session } = useAccount();
  const toast = useFeedbackToast();
  const isOwner = session.status === "ready" && session.data.viewer?.publicProfile?.publicId === publicId;

  async function copyLink() {
    try {
      const url = new URL(`/u/${publicId}`, window.location.origin).href;
      await navigator.clipboard.writeText(url);
      toast("已复制主页链接");
    } catch {
      toast("无法复制链接，请手动从地址栏复制。");
    }
  }

  return (
    <div className={className}>
      {isOwner && (
        <Link className={actionBtnClassName} href="/account?tab=profile" prefetch={false}>
          管理主页设置
        </Link>
      )}
      <button type="button" className={actionBtnClassName} onClick={copyLink}>
        复制主页链接
      </button>
    </div>
  );
}

export function PublicProfileTabs({
  publicId,
  stats,
  initialActivity,
  lists,
  initialFavorites,
  styles,
}: {
  publicId: string;
  stats: { contributions: number; comments: number; lists: number; favorites?: number };
  initialActivity: PublicProfileActivityPage;
  lists: PublicProfileListSummary[];
  initialFavorites: PublicProfileFavoritePage | null;
  styles: Record<string, string>;
}) {
  const [activeTab, setActiveTab] = useState<ProfileTab>("activity");
  const [activityItems, setActivityItems] = useState<PublicProfileActivityItem[]>(initialActivity.items);
  const [activityCursor, setActivityCursor] = useState<string | null>(initialActivity.nextCursor);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState("");

  const [favoriteItems, setFavoriteItems] = useState<PublicProfileFavoriteItem[]>(initialFavorites?.items ?? []);
  const [favoriteCursor, setFavoriteCursor] = useState<string | null>(initialFavorites?.nextCursor ?? null);
  const [favoriteLoading, setFavoriteLoading] = useState(false);
  const [favoriteError, setFavoriteError] = useState("");

  async function loadMoreActivity() {
    if (!activityCursor || activityLoading) return;
    setActivityLoading(true);
    setActivityError("");
    try {
      const page = await communityRequest<PublicProfileActivityPage>(
        `/api/public-profiles/${encodeURIComponent(publicId)}/activity?cursor=${encodeURIComponent(activityCursor)}`,
      );
      setActivityItems(current => [...current, ...page.items]);
      setActivityCursor(page.nextCursor);
    } catch (err) {
      if (err instanceof RequestError && err.status === 404) {
        setActivityError("该公开主页已关闭或不可用。");
        setActivityCursor(null);
      } else {
        setActivityError(messageFor(err));
      }
    } finally {
      setActivityLoading(false);
    }
  }

  async function loadMoreFavorites() {
    if (!favoriteCursor || favoriteLoading) return;
    setFavoriteLoading(true);
    setFavoriteError("");
    try {
      const page = await communityRequest<PublicProfileFavoritePage>(
        `/api/public-profiles/${encodeURIComponent(publicId)}/favorites?cursor=${encodeURIComponent(favoriteCursor)}`,
      );
      setFavoriteItems(current => [...current, ...page.items]);
      setFavoriteCursor(page.nextCursor);
    } catch (err) {
      if (err instanceof RequestError && err.status === 404) {
        setFavoriteError("收藏列表已关闭或不可用。");
        setFavoriteCursor(null);
      } else {
        setFavoriteError(messageFor(err));
      }
    } finally {
      setFavoriteLoading(false);
    }
  }

  const activityTotal = stats.contributions + stats.comments;

  return (
    <section className="panel" aria-label="公开内容分区">
      <div className={styles.tabBar} role="tablist" aria-label="主页内容切换">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "activity"}
          className={styles.tabButton}
          onClick={() => setActiveTab("activity")}
        >
          <span>动态</span>
          <span className={styles.tabCount}>{activityTotal}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "lists"}
          className={styles.tabButton}
          onClick={() => setActiveTab("lists")}
        >
          <span>公开清单</span>
          <span className={styles.tabCount}>{stats.lists}</span>
        </button>
        {initialFavorites !== null && (
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "favorites"}
            className={styles.tabButton}
            onClick={() => setActiveTab("favorites")}
          >
            <span>收藏</span>
            <span className={styles.tabCount}>{stats.favorites ?? favoriteItems.length}</span>
          </button>
        )}
      </div>

      {activeTab === "activity" && (
        <div role="tabpanel" aria-label="公开动态">
          {!activityItems.length ? (
            <p className={styles.empty}>暂无公开动态。</p>
          ) : (
            <>
              <ol className={styles.list}>
                {activityItems.map((item) => (
                  <li key={`${item.kind}:${item.id}`} className={styles.item}>
                    <div className={styles.itemHead}>
                      <span className={`${styles.badge} ${item.kind === "contribution" ? styles.contribBadge : styles.commentBadge}`}>
                        {item.kind === "contribution"
                          ? contributionLabels[item.contributionKind]
                          : item.isReply ? "参与回复" : "发表评论"}
                      </span>
                      <Link href={item.href} prefetch={false} className={styles.pluginLink}>
                        {item.plugin.name}
                      </Link>
                      <time className={styles.meta} dateTime={item.at}>
                        {activityTime.format(new Date(item.at))}
                      </time>
                    </div>
                    {item.kind === "comment" && (
                      <Link href={item.href} prefetch={false} className={styles.excerptLink}>
                        {item.experience && <span className={styles.expTag}>{experienceLabels[item.experience]}</span>}
                        <span>{item.body}</span>
                      </Link>
                    )}
                  </li>
                ))}
              </ol>
              {activityError && <p className="inline-problem" role="alert">{activityError}</p>}
              {activityCursor && (
                <div className={styles.more}>
                  <Button type="button" variant="outline" disabled={activityLoading} waiting={activityLoading} onClick={loadMoreActivity}>
                    {activityLoading ? "加载中…" : "加载更多动态"}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {activeTab === "lists" && (
        <div role="tabpanel" aria-label="公开清单">
          {!lists.length ? (
            <p className={styles.empty}>暂未在主页展示公开清单。</p>
          ) : (
            <ul className={styles.listCards}>
              {lists.map((list) => (
                <li key={list.id}>
                  <Link href={list.href} prefetch={false} className={styles.listCard}>
                    <div className={styles.listCardHead}>
                      <strong>{list.title}</strong>
                      <span className={styles.listCardCount}>{list.count} 款插件</span>
                    </div>
                    <p className={styles.listCardPreview}>
                      {list.previewPlugins.map(p => p.name).join(" · ")}
                      {list.count > list.previewPlugins.length ? " 等" : ""}
                    </p>
                    <span className={styles.listCardAction}>
                      查看清单 <ArrowRight size={14} variant="soft" trigger="none" aria-hidden="true" />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {activeTab === "favorites" && initialFavorites !== null && (
        <div role="tabpanel" aria-label="公开收藏">
          {!favoriteItems.length ? (
            <p className={styles.empty}>暂无公开收藏的插件。</p>
          ) : (
            <>
              <ul className={styles.favoriteList}>
                {favoriteItems.map((item) => (
                  <li key={item.pluginId}>
                    <Link href={`/plugins/${item.pluginId}`} prefetch={false} className={styles.favoriteCard}>
                      <PluginIcon id={item.pluginId} category={item.category} repositoryUrl={item.repositoryUrl} />
                      <div className={styles.favoriteCopy}>
                        <div className={styles.favoriteTitleRow}>
                          <strong>{item.name}</strong>
                          <span>{item.author}</span>
                        </div>
                        <p>{item.summary}</p>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
              {favoriteError && <p className="inline-problem" role="alert">{favoriteError}</p>}
              {favoriteCursor && (
                <div className={styles.more}>
                  <Button type="button" variant="outline" disabled={favoriteLoading} waiting={favoriteLoading} onClick={loadMoreFavorites}>
                    {favoriteLoading ? "加载中…" : "加载更多收藏"}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
