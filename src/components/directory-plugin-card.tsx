import type { ReactNode } from "react";
import type { DirectoryPlugin } from "@/data/catalog-types";
import type { CommunityFeed } from "@/lib/community";
import { formatCount, isStale } from "@/lib/metrics";
import { PluginStatus, RatingStatus } from "./plugin-status";
import { PluginCardIdentity } from "./plugin-summary";

export function DirectoryStar() {
  return <svg width={16} height={16} viewBox="0 -3 31 31" fill="currentColor" stroke="currentColor" strokeWidth={1.6}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M15.5 1.8 18.7 9l7.8.8-5.9 5.3 1.8 7.7-6.9-4-6.9 4 1.8-7.7-5.9-5.3 7.8-.8Z" />
  </svg>;
}

/** One card layout for the public directory and catalog management. */
export function DirectoryPluginCard({ plugin, relation, showAuthorCard, headingLevel: Heading = "h3", categoryLabel, sort = "recommended", rating, freshnessAt, search = "", icon, action, footerAction, onNavigate, href, plainStatus = false, suppressStaleBadge = false }: {
  plugin: DirectoryPlugin;
  relation?: string;
  showAuthorCard?: boolean;
  headingLevel?: "h2" | "h3" | "h4";
  categoryLabel?: string;
  sort?: string;
  rating: CommunityFeed["rating"] | "loading" | "unavailable";
  freshnessAt: number;
  search?: string;
  icon?: ReactNode;
  action?: ReactNode;
  footerAction?: ReactNode;
  onNavigate?: () => void;
  href?: string;
  plainStatus?: boolean;
  suppressStaleBadge?: boolean;
}) {
  const { github, npm: { downloads } } = plugin.metrics;
  const hostStar = plugin.subpath ? `插件位于 ${plugin.subpath}，Star 属于整个仓库` : undefined;
  return (
    <article className="directory-row" data-plugin={plugin.id} data-category={plugin.category}>
      <PluginCardIdentity
        plugin={plugin}
        showAuthorCard={showAuthorCard}
        search={search}
        relation={relation}
        headingLevel={Heading}
        categoryLabel={categoryLabel}
        onNavigate={onNavigate}
        href={href}
        icon={icon}
        action={action}
      />
      <div className="directory-card-status">
        {plugin.metrics.github?.archived === true && <PluginStatus plain={plainStatus} kind="archive" />}
        {plugin.featured && <PluginStatus plain={plainStatus} kind="editorial" />}
        <RatingStatus plain={plainStatus} rating={rating} />
      </div>
      {(github || downloads || sort === "newest") && <div className="directory-card-footer">
        {(github || downloads) && <div className="directory-card-metrics">
          {github && (
            <span className="card-metric" title={hostStar}>
              <DirectoryStar />
              <span>{hostStar ? "宿主 Star" : "Star"} <strong>{formatCount(github.stars)}</strong></span>
              {hostStar && <span className="sr-only">。{hostStar}。</span>}
            </span>
          )}
          {downloads && (() => {
            const stale = isStale(downloads.lastSuccessAt, freshnessAt);
            const cutoff = downloads.end?.trim() || "";
            const showDate = !(stale && suppressStaleBadge);
            return (
              <span className="card-metric card-downloads">
                <span>近 30 天下载 <strong>{formatCount(downloads.count)}</strong></span>
                {showDate && cutoff ? (
                  <span className={stale ? "metric-stale" : "metric-cutoff"}>截至 {cutoff}</span>
                ) : showDate && stale ? (
                  <span className="metric-stale">待更新</span>
                ) : null}
              </span>
            );
          })()}
        </div>}
        {sort === "newest" && <span className="card-metric directory-card-date">{plugin.addedAt ? `${plugin.addedAt} 收录` : "收录日期待补充"}</span>}
      </div>}
      {footerAction && <div className="directory-row-actions">{footerAction}</div>}
    </article>
  );
}
