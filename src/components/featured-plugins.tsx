import Link from "next/link";
import ArrowRight from "kubai-icons-react/icons/arrow-right";
import TrendingUp from "kubai-icons-react/icons/trending-up";
import { pluginHref } from "@/lib/plugin-links";
import { formatCount } from "@/lib/metrics";
import type { FeaturedCard } from "@/lib/home-directory";
import { AuthorHoverCard } from "./author-hover-card";
import { PluginIcon } from "./plugin-icon";
import { DirectoryStar } from "./directory-plugin-card";
import { Button } from "./ui/button";

function FeaturedStars({ stars, subpath }: Pick<FeaturedCard, "stars" | "subpath">) {
  if (stars === undefined) return null;
  return <span className="card-metric">
    <DirectoryStar />
    <span>{subpath ? "宿主 Star" : "Star"} <strong>{formatCount(stars)}</strong></span>
  </span>;
}

export function FeaturedPlugins({ featured, search, onViewAll, onOpenPlugin }: {
  featured: readonly FeaturedCard[];
  search: string; onViewAll: () => void; onOpenPlugin: () => void;
}) {
  if (!featured.length) return null;
  return (
    <section className="featured-section" aria-labelledby="featured-title">
      <div className="section-head">
        <h2 id="featured-title" className="section-title">精选插件</h2>
        <div className="featured-actions">
          <Link href="/trending" className="featured-trending-link" data-kubai-trigger>
            <TrendingUp size={16} variant="color" color="var(--accent)" trigger="parent" aria-hidden="true" />
            <span>本周上升榜</span>
          </Link>
          <Button variant="link" className="section-link" onClick={onViewAll}>查看全部精选</Button>
        </div>
      </div>
      <div className="feature-grid" data-count={featured.length}>
        {featured.map((plugin) => (
          <article className="feature-card" data-category={plugin.category} key={plugin.id}>
            <div className="feature-body">
              <div className="feature-title-row">
                <PluginIcon id={plugin.id} category={plugin.category} repositoryUrl={plugin.repositoryUrl} />
                <div className="feature-identity">
                  <h3>
                    <Link className="feature-link" href={pluginHref(plugin.id, search)} prefetch={false} onNavigate={onOpenPlugin}>
                      {plugin.name}
                      <ArrowRight size={18} variant="soft" trigger="none" aria-hidden="true" />
                    </Link>
                  </h3>
                  <AuthorHoverCard plugin={plugin} />
                </div>
              </div>
              <p className="feature-summary">{plugin.shortDescription || plugin.summary}</p>
              <div className="feature-meta">
                <ul className="plugin-tags" aria-label="插件分类"><li className="plugin-category">{plugin.categoryLabel}</li></ul>
                <FeaturedStars stars={plugin.stars} subpath={plugin.subpath} />
              </div>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
