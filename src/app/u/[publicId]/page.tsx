import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import ArrowLeft from "kubai-icons-react/icons/arrow-left";
import ChevronRight from "kubai-icons-react/icons/chevron-right";
import { AccountControl } from "@/components/account/control";
import { BrandLogo, BrandName } from "@/components/brand-logo";
import { CatalogPresentation } from "@/components/catalog-presentation";
import { Avatar } from "@/components/community/avatar";
import { ContributionBadge } from "@/components/community/contribution-badge";
import { PluginIcon } from "@/components/plugin-icon";
import { PublicProfileActions, PublicProfileTabs } from "@/components/public-profile-view";
import { QuickSearchTrigger } from "@/components/quick-search-link";
import { SiteFooter } from "@/components/site-footer";
import { ThemeControl } from "@/components/theme/theme-control";
import { brand } from "@/data/plugins";
import { contributionLevels } from "@/lib/contributions";
import { readPublicCatalog } from "@/server/catalog/public-runtime";
import { readPublicProfile } from "@/server/community/public-profile";
import styles from "./page.module.css";

const joinedMonth = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "long",
  timeZone: "Asia/Shanghai",
});

export async function generateMetadata({ params }: { params: Promise<{ publicId: string }> }): Promise<Metadata> {
  const { publicId } = await params;
  const data = await readPublicProfile(publicId);
  return {
    title: data ? `${data.profile.name} 的公开主页 | ${brand.name}` : `公开主页 | ${brand.name}`,
    robots: { index: false, follow: false },
  };
}

export default async function PublicProfilePage({ params }: { params: Promise<{ publicId: string }> }) {
  await connection();
  const { publicId } = await params;
  const catalog = await readPublicCatalog();
  const data = await readPublicProfile(publicId, catalog);
  if (!data) notFound();

  const levelTitle = contributionLevels[data.contributionLevel] ?? contributionLevels[1];
  const featured = catalog.publicPlugins.filter(plugin => plugin.featured);
  const picks = (featured.length >= 4 ? featured : [...featured, ...catalog.publicPlugins.filter(p => !p.featured)]).slice(0, 4);

  return (
    <div className="site-shell">
      <a href="#main-content" className="skip-link">跳到主要内容</a>
      <header className="site-header">
        <div className="container-width detail-header">
          <Link className="brand" href="/" prefetch={false} aria-label={`${brand.name} 首页`}>
            <span className="brand-icon"><BrandLogo /></span>
            <BrandName />
          </Link>
          <div className="header-actions">
            <QuickSearchTrigger />
            <Link className="back-link" href="/#plugins" prefetch={false}>
              <ArrowLeft size={18} variant="soft" trigger="none" aria-hidden="true" />返回目录
            </Link>
            <ThemeControl />
            <AccountControl location={{ kind: "home" }} />
          </div>
        </div>
      </header>

      <main id="main-content" className="container-width public-detail">
        <CatalogPresentation value={catalog.presentation}>
          <div className={styles.layout}>
            <div className={styles.main}>
              <section className={`panel ${styles.hero}`} aria-label="成员公开信息">
                <div className={styles.identity}>
                  <div className={styles.avatarWrap}>
                    <Avatar {...data.profile} />
                  </div>
                  <div className={styles.identityText}>
                    <div className={styles.nameRow}>
                      <h1>{data.profile.name}</h1>
                      <ContributionBadge level={data.contributionLevel} size={24} />
                      <span className={styles.levelTag}>Lv.{data.contributionLevel}</span>
                    </div>
                    <p className={styles.summary}>
                      于 <time dateTime={data.joinedAt}>{joinedMonth.format(new Date(data.joinedAt))}</time> 加入社区 ·
                      公开采纳 <strong>{data.stats.contributions}</strong> 次贡献 ·
                      发表 <strong>{data.stats.comments}</strong> 条评论
                      {data.stats.lists > 0 && <> · 公开 <strong>{data.stats.lists}</strong> 份清单</>}
                      {data.stats.favorites !== undefined && <> · 收藏 <strong>{data.stats.favorites}</strong> 款插件</>}
                    </p>
                  </div>
                </div>
                <PublicProfileActions
                  publicId={data.publicId}
                  className={styles.actions}
                  actionBtnClassName={styles.actionBtn}
                />
              </section>

              <PublicProfileTabs
                publicId={data.publicId}
                stats={data.stats}
                initialActivity={data.activity}
                lists={data.lists}
                initialFavorites={data.favorites}
                styles={styles}
              />
            </div>

            <aside className={styles.aside} aria-label="社区引导与站点精选">
              <section className={`panel ${styles.asideCard}`}>
                <h2>社区贡献等级</h2>
                <p className={styles.asideCopy}>
                  当前为 <strong>Lv.{data.contributionLevel} {levelTitle}</strong>。提交新插件收录、资料纠错或可复现问题报告并被采纳后，会自动累积社区贡献等级。
                </p>
                <div className={styles.asideLinks}>
                  <Link className={styles.asideLink} href="/faq#contributions" prefetch={false}>
                    <span>了解贡献等级规则</span>
                    <ChevronRight size={16} variant="soft" trigger="none" aria-hidden="true" />
                  </Link>
                  <Link className={styles.asideLink} href="/submit" prefetch={false}>
                    <span>提交插件或纠错</span>
                    <ChevronRight size={16} variant="soft" trigger="none" aria-hidden="true" />
                  </Link>
                </div>
              </section>

              {picks.length > 0 && (
                <section className={`panel ${styles.asideCard}`} aria-label="站点精选插件">
                  <div className={styles.asideHead}>
                    <h2>站点精选</h2>
                    <span className={styles.asideTag}>编辑推荐</span>
                  </div>
                  <ul className={styles.pickList}>
                    {picks.map((plugin) => (
                      <li key={plugin.id}>
                        <Link href={`/plugins/${plugin.id}`} prefetch={false} className={styles.pickItem}>
                          <PluginIcon id={plugin.id} category={plugin.category} repositoryUrl={plugin.repositoryUrl} />
                          <div className={styles.pickCopy}>
                            <strong>{plugin.name}</strong>
                            <span>{plugin.shortDescription || plugin.summary}</span>
                          </div>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </aside>
          </div>
        </CatalogPresentation>
      </main>
      <SiteFooter />
    </div>
  );
}
