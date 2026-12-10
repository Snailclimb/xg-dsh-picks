import type { ReactNode } from "react";
import Link from "next/link";
import type { DirectoryPlugin, Plugin } from "@/data/catalog-types";
import { categories } from "@/data/plugins";
import { pluginHref } from "@/lib/plugin-links";
import { categoryIcons, defaultCategoryIcon } from "./icons";
import { PluginStatus } from "./plugin-status";
import { AuthorHoverCard } from "./author-hover-card";
import { PluginIcon } from "./plugin-icon";

/** Shared directory card body used by the public grid and the admin preview. */
export function PluginCardIdentity({ plugin, search = "", relation, headingLevel: Heading = "h3", action, icon, showAuthorCard, categoryLabel, onNavigate, href: targetHref }: {
  plugin: DirectoryPlugin;
  search?: string;
  relation?: string;
  headingLevel?: "h2" | "h3" | "h4";
  action?: ReactNode;
  icon?: ReactNode;
  showAuthorCard?: boolean;
  categoryLabel?: string;
  onNavigate?: () => void;
  href?: string;
}) {
  const [, context] = plugin.tags;
  const label = categoryLabel ?? ("categoryLabel" in plugin ? plugin.categoryLabel : undefined) ?? categories.find(({ id }) => id === plugin.category)?.label;
  const href = targetHref ?? pluginHref(plugin.id, search);
  return (
    <>
      <div className="plugin-top">
        {icon ?? <PluginIcon id={plugin.id} category={plugin.category} repositoryUrl={plugin.repositoryUrl} />}
        <div className="plugin-name"><Heading><Link href={href} prefetch={false} onNavigate={onNavigate}>{plugin.name}</Link></Heading>
          {showAuthorCard ? <AuthorHoverCard plugin={plugin} /> : <p>{plugin.author}</p>}
        </div>
        {action}
      </div>
      <div className="directory-row-copy">
        <p>{plugin.shortDescription || plugin.summary}</p>
        <ul className="plugin-tags" aria-label="用途和接入条件">
          {relation && <li>{relation}</li>}
          {label && <li className="plugin-category">{label}</li>}
          {context && <li>{context}</li>}
        </ul>
      </div>
    </>
  );
}

/** Shared detail hero used by the public detail page and the admin preview. */
export type PluginIntroIdentity = Pick<Plugin, "id" | "name" | "author" | "repositoryUrl" | "category" | "summary" | "shortDescription" | "introImageUrl">;

export function PluginDetailIntro({ plugin, icon, actions, highlights, metadata, rating, featured = false, listed = false, showCategoryIcon = true, categoryLabel }: {
  plugin: PluginIntroIdentity;
  icon?: ReactNode;
  actions?: ReactNode;
  highlights?: ReactNode;
  metadata?: ReactNode;
  rating?: ReactNode;
  featured?: boolean;
  listed?: boolean;
  showCategoryIcon?: boolean;
  categoryLabel?: string;
}) {
  const category = categories.find((entry) => entry.id === plugin.category);
  const CategoryIcon = Object.hasOwn(categoryIcons, plugin.category) ? categoryIcons[plugin.category as keyof typeof categoryIcons] : defaultCategoryIcon;
  const subtitle = plugin.shortDescription || plugin.summary.trim().split(/\r?\n/)[0]?.trim();
  return (
    <header className={rating ? "detail-hero detail-hero--with-rating" : highlights ? "detail-hero detail-hero--with-highlights" : "detail-hero"}>
      {icon ?? <PluginIcon id={plugin.id} category={plugin.category} repositoryUrl={plugin.repositoryUrl} size="title" />}
      <div className="detail-intro">
        <div className="detail-title-row">
          <h1>{plugin.name}</h1>
          {featured && <PluginStatus kind="editorial" />}
        </div>
        {(rating || plugin.shortDescription) && subtitle && <p className="detail-subtitle">{subtitle}</p>}
        <div className="detail-kicker" data-category={plugin.category}>
          <span>{showCategoryIcon ? <CategoryIcon size={16} variant="soft" trigger="none" /> : null}{categoryLabel ?? category?.label}</span>
          <span>{plugin.author}</span>
          {listed && <PluginStatus kind="listed" plain={!showCategoryIcon} />}
          {metadata}
        </div>
        {!listed && !rating && <p className="detail-summary">{plugin.summary}</p>}
      </div>
      {highlights && <div className="detail-hero-highlights">{highlights}</div>}
      {actions ? <div className="detail-hero-actions">{actions}</div> : null}
      {rating}
    </header>
  );
}
