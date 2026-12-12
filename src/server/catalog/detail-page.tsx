import { DirectoryReturn } from "@/components/directory-return";
import type { ReactNode } from "react";
import { BrandLogo, BrandName } from "@/components/brand-logo";
import { indexableOrigin, publicMetadata } from "@/lib/public-site";
import { SuiteCommunity } from "@/components/suite-community";
import { CatalogPresentation } from "@/components/catalog-presentation";
import { githubRepositoryOwner } from "@/data/plugin-icons";
import { connection } from "next/server";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect, redirect } from "next/navigation";
import { Community, CommunityCommentsSlot } from "@/components/community/community";
import { CategoryRecommendations } from "@/components/category-recommendations";
import { AccountControl } from "@/components/account/control";
import { ThemeControl } from "@/components/theme/theme-control";
import { InstallCommand } from "@/components/install-command";
import { PluginDetailHeader } from "@/components/plugin-actions";
import { PluginMediaPanel } from "@/components/plugin-cover";
import { PublicPluginMetrics, PluginSource } from "@/components/plugin-metrics";
import { RepositoryOwner } from "@/components/repository-owner";
import { QuickSearchTrigger } from "@/components/quick-search-link";
import { SiteFooter } from "@/components/site-footer";
import { brand } from "@/data/plugins";
import { pluginMedia } from "@/data/plugin-media";
import { categoryRecommendations } from "@/lib/category-recommendations";
import { editorialPickReason } from "@/lib/editorial-picks";
import { PluginIntroduction } from "@/components/plugin-introduction";
import { groupPluginIds } from "@/lib/directory";
import { FeedbackDialog } from "@/components/submit-feedback";
import { initialFilters, writeFilters } from "@/lib/filters";
import { freshnessSnapshot } from "@/lib/metrics";
import { pluginHref } from "@/lib/plugin-links";
import type { Plugin } from "@/data/catalog-types";
import { readPublicCatalog } from "./public-runtime";
import { selectPresentation } from "./presentation";
import { runtimeCatalogEnabled } from "./config";
import { DetailMetricBoundary, readPluginMetrics } from "./detail-metric-boundary";
import { RecentPluginRecorder } from "@/components/command-palette";

function pluginShareImage(plugin: Plugin, origin?: string): string | undefined {
  if (plugin.introImageUrl) return plugin.introImageUrl;
  const media = pluginMedia(plugin.id);
  if (!media) return undefined;
  return origin ? new URL(media.path, origin).toString() : media.path;
}

type Params = { params: Promise<{ id: string }> };
export async function pluginMetadata({ params }: Params): Promise<Metadata> {
  const { id } = await params;
  if (runtimeCatalogEnabled()) await connection();
  const plugin = (await readPublicCatalog()).publicPlugin(id);
  if (!plugin) notFound();
  const origin = indexableOrigin();
  const path = "/plugins/" + encodeURIComponent(plugin.id);
  const title = `${plugin.name} | ${brand.name}`;
  const description = plugin.shortDescription || plugin.summary;
  const image = pluginShareImage(plugin, origin);
  return {
    ...publicMetadata(path),
    title,
    description,
    openGraph: {
      type: "website",
      locale: "zh_CN",
      siteName: brand.name,
      title,
      description,
      ...(origin ? { url: new URL(path, origin).toString() } : {}),
      ...(image ? { images: [{ url: image, alt: plugin.name }] } : {}),
    },
    twitter: {
      card: image ? "summary_large_image" : "summary",
      title,
      description,
      ...(image ? { images: [image] } : {}),
    },
  };
}

export async function PublicPluginPage({ id, directorySearch, live }: {
  id: string; directorySearch?: string; live?: boolean;
}) {
  const runtime = runtimeCatalogEnabled();
  if (runtime) await connection();
  const catalog = await readPublicCatalog();
  const destination = catalog.publicPluginRedirect(id);
  if (destination) {
    if (runtime) redirect(destination);
    permanentRedirect(destination);
  }
  const plugin = catalog.publicPlugin(id);
  if (!plugin) notFound();
  return <PluginDetail plugin={plugin} catalog={catalog} directorySearch={directorySearch} live={live} />;
}

function PluginDetail({ plugin, catalog, directorySearch = "", live = false }: {
  plugin: Plugin; catalog: Awaited<ReturnType<typeof readPublicCatalog>>; directorySearch?: string; live?: boolean;
}) {
  const { id } = plugin;
  const { publicGroups, publicPlugin, publicPlugins, publicSuiteMembers } = catalog;
  const suiteMembers = publicSuiteMembers(id);
  const metrics = readPluginMetrics(plugin, live, catalog);
  const freshnessAt = freshnessSnapshot();
  const reason = editorialPickReason(plugin);
  const sourceUrl = plugin.sourceDocUrl ?? plugin.repositoryUrl;

  const sourceLabel = plugin.sourceDocUrl ? "查看作者文档" : "查看 GitHub 仓库";
  const categoryLabel = catalog.registry.find(({ id }) => id === plugin.category)?.label ?? plugin.category;
  const categoryHref = "/" + writeFilters("", { ...initialFilters, category: plugin.category }) + "#plugins";
  const group = publicGroups.find((entry) => groupPluginIds(entry).includes(id));
  const others = group ? groupPluginIds(group).flatMap((item) => {
    if (item === id) return [];
    const related = publicPlugin(item);
    return related ? [related] : [];
  }) : [];
  const recommendations = categoryRecommendations(others.length ? [] : publicPlugins, plugin);
  const recommendationCandidates = [...recommendations.pinned, ...recommendations.pool];
  const presentation = selectPresentation(catalog.presentation, [plugin, ...recommendationCandidates]);

  const details = <>
    <PluginIntroduction plugin={plugin}>
      {reason && <div className="editorial-pick-note">
        <strong>推荐理由</strong>
        <p>{reason}</p>
      </div>}
      {suiteMembers.length > 0 && <>
        <p>一套安装入口，统一配置工作台能力。以下为已收录的 {suiteMembers.length} 项功能，安装与兼容条件请以作者套件说明为准。</p>
        <ul className="suite-capabilities">{suiteMembers.map(member => <li key={member.id}>
          <strong>{member.name}</strong><p>{member.summary}</p>
          {member.sourceDocUrl && <a href={member.sourceDocUrl} target="_blank" rel="noopener noreferrer">功能文档 ↗</a>}
        </li>)}</ul>
      </>}
      <PluginMediaPanel id={id} name={plugin.name} category={plugin.category} />
    </PluginIntroduction>

    <section id="install" className="panel install-hero" aria-labelledby="install-title" tabIndex={-1}>
      <h2 id="install-title" className="section-title">安装前须知</h2>
      <dl className="detail-list">
        <div><dt>前置条件</dt><dd>{plugin.requirements}</dd></div>
        <div><dt>已知限制</dt><dd>{plugin.limitations}</dd></div>
        <div><dt>平台与入口</dt><dd>{plugin.platforms}</dd></div>
        <div><dt>服务与费用</dt><dd>{plugin.cost}</dd></div>
      </dl>
      {plugin.install ? <>
        <p className="install-guidance">确认以上条件后运行安装命令，配置方法见<a href={sourceUrl} target="_blank" rel="noopener noreferrer">{plugin.sourceDocUrl ? "作者文档" : "作者仓库说明"}</a>。</p>
        <InstallCommand install={plugin.install} requirements={plugin.requirements} />
      </> : <p className="install-unavailable">请参阅<a href={sourceUrl} target="_blank" rel="noopener noreferrer">{plugin.sourceDocUrl ? "作者文档" : "作者仓库说明"}</a>安装。</p>}
    </section>
  </>;

  const origin = indexableOrigin();
  const shareImage = pluginShareImage(plugin, origin);
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: plugin.name,
    description: plugin.shortDescription || plugin.summary,
    applicationCategory: categoryLabel,
    operatingSystem: plugin.platforms,
    ...(origin ? { url: new URL("/plugins/" + encodeURIComponent(id), origin).toString() } : {}),
    codeRepository: plugin.repositoryUrl,
    author: { "@type": "Person", name: plugin.author },
    ...(shareImage ? { image: shareImage } : {}),
  };

  return (
    <CatalogPresentation value={presentation}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <RecentPluginRecorder pluginId={id} />
      <a href="#main-content" className="skip-link">跳到主要内容</a>
      <header className="site-header">
        <div className="container-width detail-header">
          <Link className="brand" href="/" prefetch={false} aria-label={`${brand.name} 首页`}>
            <span className="brand-icon"><BrandLogo /></span><BrandName />
          </Link>
          <div className="header-actions">
            <QuickSearchTrigger />
            <DirectoryReturn search={directorySearch} />
            <span className="header-divider" aria-hidden="true" />
            <ThemeControl />
            <AccountControl location={{ kind: "plugin", pluginId: id }} />
          </div>
        </div>
      </header>
      <main id="main-content" className="container-width public-detail">
        <nav className="detail-breadcrumbs" aria-label="面包屑">
          <ol role="list">
            <li><Link href="/#plugins" prefetch={false}>全部插件</Link></li>
            <li><span aria-hidden="true">/</span><Link href={categoryHref} prefetch={false}>{categoryLabel}</Link></li>
            <li><span aria-hidden="true">/</span><span aria-current="page">{plugin.name}</span></li>
          </ol>
        </nav>
        <div className="detail-columns">
          <CommunityPage plugin={plugin} members={suiteMembers.map(({ id, name }) => ({ id, name }))}>
            <PluginDetailHeader
              plugin={{ id, name: plugin.name, author: plugin.author, category: plugin.category, repositoryUrl: plugin.repositoryUrl, summary: plugin.summary, shortDescription: plugin.shortDescription, introImageUrl: plugin.introImageUrl }}
              categoryLabel={categoryLabel}
              featured={Boolean(plugin.featured)}
              publicOrigin={indexableOrigin()}
              listed={plugin.verification === "已收录"} />
            <div className="detail-main">
              {details}
              <CommunityCommentsSlot />
              {group && <section className="panel detail-related" aria-labelledby="related-title">
                <h2 id="related-title" className="section-title">{group.kind === "suite" ? "所属套件" : "同仓库插件"}</h2>
                <p>{group.name}</p>
                <ul>{others.slice(0, 5).map((related) => <li key={related.id}>
                  <Link href={pluginHref(related.id, directorySearch)} prefetch={false}>{related.name}</Link>
                  {related.id === group.parentPluginId && <span className="related-kind">套件安装包</span>}
                </li>)}</ul>
                {others.length > 5 && <details>
                  <summary>查看其余 {others.length - 5} 个插件</summary>
                  <ul>{others.slice(5).map((related) => <li key={related.id}>
                    <Link href={pluginHref(related.id, directorySearch)} prefetch={false}>{related.name}</Link>
                  </li>)}</ul>
                </details>}
              </section>}
            </div>
          </CommunityPage>
          <aside className="detail-sidebar" aria-labelledby="metrics-title">
            <section className="panel">
              <h2 id="metrics-title" className="section-title">来源与维护</h2>
              <DetailMetricBoundary metrics={metrics}>
                {metrics => <PublicPluginMetrics plugin={plugin} metrics={metrics} freshnessAt={freshnessAt} />}
              </DetailMetricBoundary>
              {plugin.subpath && <p className="detail-metric-scope">Star、Fork、Issue 和推送时间来自整个仓库。</p>}
              <PluginSource plugin={plugin} showSource={false} />
              <div className="panel-links">
                <a href={sourceUrl} target="_blank" rel="noopener noreferrer">{sourceLabel}</a>
                <FeedbackDialog plugin={{ id, name: plugin.name, repositoryUrl: plugin.repositoryUrl, sourceDocUrl: plugin.sourceDocUrl }}><button type="button" className="feedback-correction">资料纠错与使用反馈</button></FeedbackDialog>
                <Link href="/faq#plugin-labels">标识与评分说明</Link>
              </div>
            </section>
            <RepositoryOwner author={plugin.author} repositoryUrl={plugin.repositoryUrl} pluginCount={catalog.authors.get(githubRepositoryOwner(plugin.repositoryUrl)?.toLowerCase() ?? "")?.plugins.length ?? 0} />
            {recommendationCandidates.length > 0 && <CategoryRecommendations key={id} category={plugin.category}
              pluginId={id} recommendations={recommendations} directorySearch={directorySearch} />}
          </aside>
        </div>
      </main>
      <SiteFooter />
    </CatalogPresentation>
  );
}


function CommunityPage({ plugin, members, children }: {
  plugin: Plugin; members: { id: string; name: string }[]; children: ReactNode;
}) {
  return members.length
    ? <SuiteCommunity id={plugin.id} name={plugin.name} members={members}>{children}</SuiteCommunity>
    : <Community pluginId={plugin.id}>{children}</Community>;
}
