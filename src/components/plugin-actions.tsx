"use client";

import { EngagementControl } from "./community/engagement";
import { useId, useRef, useState } from "react";
import Bookmark from "kubai-icons-react/icons/bookmark";
import BookmarkCheck from "kubai-icons-react/icons/bookmark-check";
import ListChecks from "kubai-icons-react/icons/list-checks";
import type { LoginDestination } from "@/lib/community";
import { Button } from "./ui/button";
import { DisclosureChevron } from "./ui/disclosure-chevron";
import { useAccount } from "./account/session";
import { useFavoriteAction } from "./account/favorite";
import { LoginDialog } from "./account/login-dialog";
import { GitHubMark } from "./ui/github-mark";
import { PluginDetailIntro, type PluginIntroIdentity } from "./plugin-summary";
import { PluginShare } from "./plugin-share";
import { CommunityRatingSlot } from "./community/community";

export function PluginDetailHeader({ plugin, categoryLabel, featured, listed, publicOrigin }: {
  plugin: PluginIntroIdentity;
  categoryLabel: string;
  featured: boolean;
  listed: boolean;
  publicOrigin?: string;
}) {
  const { id, name } = plugin;
  const { favoriteIds, session } = useAccount();
  const [loginTarget, setLoginTarget] = useState<LoginDestination>();
  const [moreOpen, setMoreOpen] = useState(false);
  const moreId = useId();
  const moreToggleRef = useRef<HTMLButtonElement>(null);
  const saved = favoriteIds.has(id);
  const favorite = useFavoriteAction();
  const label = saved ? `取消收藏 ${name}` : `收藏 ${name}`;
  const viewer = session.status === "ready" ? session.data.viewer : null;
  const loginAvailable = session.status === "ready" ? session.data.loginAvailable : false;

  function signIn() {
    setLoginTarget({ kind: "plugin", pluginId: id, directory: window.location.search.slice(0, 1200), section: "" });
  }

  function toggle() {
    if (!viewer) return signIn();
    void favorite.setFavorite(id, !saved);
  }

  return (
    <>
      <EngagementControl id={id} onLogin={signIn} layout={(like, views) => <PluginDetailIntro plugin={plugin}
        categoryLabel={categoryLabel} featured={featured} listed={listed} metadata={views} rating={<CommunityRatingSlot />} actions={<>
          <div className="detail-actions-primary">
            <Button asChild className="detail-install-action">
              <a href="#install"><ListChecks size={18} variant="soft" trigger="parent" aria-hidden="true" />查看安装方式</a>
            </Button>
            <Button variant="ghost" className="favorite-toggle" aria-pressed={saved} aria-label={label}
              disabled={!favorite.ready} onClick={toggle} data-kubai-trigger>
              {saved ? <BookmarkCheck size={20} trigger="parent" variant="color" active={true} /> : <Bookmark size={20} trigger="parent" variant="soft" active={false} />}
              {saved ? "已收藏" : "收藏"}
            </Button>
            <Button
              ref={moreToggleRef}
              type="button"
              variant="ghost"
              className="detail-more-toggle"
              aria-expanded={moreOpen}
              aria-controls={moreId}
              onClick={() => setMoreOpen(open => !open)}
            >
              <span>{moreOpen ? "收起" : "更多"}</span>
              <DisclosureChevron />
            </Button>
          </div>
          <div
            id={moreId}
            className="detail-actions-secondary"
            data-expanded={moreOpen ? "true" : "false"}
            onKeyDown={event => {
              if (event.key === "Escape" && moreOpen && !(event.target instanceof HTMLElement && event.target.closest('[role="dialog"]'))) {
                setMoreOpen(false);
                moreToggleRef.current?.focus();
              }
            }}
          >
            <div className="detail-action-group" role="group" aria-label="互动与分享">
              {like}
              <PluginShare plugin={plugin} categoryLabel={categoryLabel} publicOrigin={publicOrigin} />
            </div>
            <span className="detail-action-divider" aria-hidden="true" />
            <div className="detail-action-group" role="group" aria-label="来源">
              <Button asChild variant="ghost" className="detail-source-action">
                <a href={plugin.repositoryUrl} target="_blank" rel="noopener noreferrer" aria-label="查看 GitHub 仓库"><GitHubMark size={18} />GitHub</a>
              </Button>
            </div>
          </div>
          {favorite.problem && <div className="favorite-problem">
            <p role="alert">{favorite.problem}</p>
            <Button variant="link" onClick={favorite.retry}>重试保存</Button>
          </div>}
        </>} />} />
      {loginTarget && <LoginDialog open onOpenChange={(open) => { if (!open) setLoginTarget(undefined); }}
        destination={loginTarget} loginAvailable={loginAvailable} />}
    </>
  );
}
