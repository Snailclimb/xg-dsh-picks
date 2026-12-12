import { BrandLogo, BrandName } from "@/components/brand-logo";
import { QuickSearchTrigger } from "@/components/quick-search-link";
import { SiteFooter } from "@/components/site-footer";
import { ThemeControl } from "@/components/theme/theme-control";
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import ArrowLeft from "kubai-icons-react/icons/arrow-left";
import { notFound } from "next/navigation";
import { PluginCardIdentity } from "@/components/plugin-summary";
import { CatalogPresentation } from "@/components/catalog-presentation";
import { readPublicCatalog } from "@/server/catalog/public-runtime";
import { selectPresentation } from "@/server/catalog/presentation";
import { runtimeCatalogEnabled } from "@/server/catalog/config";
import { connection } from "next/server";
import { githubOwnerAvatar } from "@/data/plugin-icons";
import { brand } from "@/data/plugins";
import { authorHref, authorPage, authorPageSize } from "@/lib/authors";
import { publicMetadata } from "@/lib/public-site";
import styles from "./page.module.css";

type Props = PageProps<"/authors/[account]">;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  if (runtimeCatalogEnabled()) await connection();
  const catalog = await readPublicCatalog();
  const author = catalog.authors.get((await params).account.toLowerCase());
  if (!author) notFound();
  const title = `${author.account} 的已收录插件 | ${brand.name}`;
  const description = `浏览 GitHub 账号 @${author.account} 名下的 ${author.plugins.length} 个已公开收录插件。`;
  return {
    ...publicMetadata(authorHref(author.account)),
    title,
    description,
    openGraph: {
      type: "website",
      locale: "zh_CN",
      siteName: brand.name,
      title,
      description,
    },
  };
}

export default async function AuthorPage({ params, searchParams }: Props) {
  if (runtimeCatalogEnabled()) await connection();
  const catalog = await readPublicCatalog();
  const author = catalog.authors.get((await params).account.toLowerCase());
  if (!author) notFound();
  const { account, plugins } = author;
  const { page, pages, offset } = authorPage((await searchParams).page, plugins.length);
  const visible = plugins.slice(offset, offset + authorPageSize);
  const avatar = catalog.presentation?.avatars?.[account.toLowerCase()] ?? githubOwnerAvatar(plugins[0].repositoryUrl);
  const href = authorHref(account);
  return <CatalogPresentation value={selectPresentation(catalog.presentation, visible)}>
    <div className="site-shell">
    <a href="#main-content" className="skip-link">跳到主要内容</a>
    <header className="site-header">
      <div className="container-width detail-header">
        <Link className="brand" href="/" prefetch={false} aria-label={`${brand.name} 首页`}>
          <span className="brand-icon"><BrandLogo /></span><BrandName />
        </Link>
        <div className="header-actions">
          <QuickSearchTrigger />
          <Link className="back-link" href="/#plugins" prefetch={false}><ArrowLeft size={18} variant="soft" trigger="none" aria-hidden="true" />全部插件</Link>
          <ThemeControl />
        </div>
      </div>
    </header>
    <main id="main-content" className={`container-width public-detail ${styles.page}`}>
      <nav className="detail-breadcrumbs" aria-label="面包屑"><ol role="list">
        <li><Link href="/#plugins" prefetch={false}>全部插件</Link></li>
        <li><span aria-hidden="true">/</span><span aria-current="page">{account}</span></li>
      </ol></nav>
      <header className={`panel ${styles.profile}`}>
        {avatar ? <Image className="author-avatar" src={avatar} alt="" width={48} height={48} unoptimized />
          : <span className="author-avatar author-avatar-fallback" aria-hidden="true">{account[0].toUpperCase()}</span>}
        <div>
          <p className="author-label">GitHub 仓库所有者</p>
          <h1>{account}</h1>
          <div className="author-meta-row">
            <a className="card-link" href={`https://github.com/${account}`} target="_blank" rel="noopener noreferrer">GitHub 主页 ↗</a>
            <span className="author-meta-sep" aria-hidden="true">·</span>
            <span>已收录 {plugins.length} 个插件</span>
          </div>
          <details className="author-attribution">
            <summary>归属与统计说明</summary>
            <p className={styles.description}>包含该账号名下不同仓库及仓库内的子插件。仓库所有者可能是个人或组织，具体作者以各插件说明为准。</p>
          </details>
        </div>
      </header>
      <section aria-labelledby="author-plugins-title">
        <h2 id="author-plugins-title" className={styles.heading}>已收录插件 <span>· {plugins.length}</span></h2>
        <div className="directory-grid">
          {visible.map(plugin => <article key={plugin.id} className="directory-row" data-plugin={plugin.id} data-category={plugin.category}>
            <PluginCardIdentity plugin={plugin} categoryLabel={catalog.registry.find(category => category.id === plugin.category)?.label} />
            <div className="directory-row-actions"><Link className="card-link" href={`/plugins/${encodeURIComponent(plugin.id)}`} prefetch={false}>查看详情 →</Link></div>
          </article>)}
        </div>
        {pages > 1 && <nav className={styles.pagination} aria-label="作者插件分页">
          {page > 1 ? <Link href={`${href}?page=${page - 1}`} prefetch={false}>上一页</Link> : <span aria-disabled="true">上一页</span>}
          <span aria-current="page">第 {page} / {pages} 页</span>
          {page < pages ? <Link href={`${href}?page=${page + 1}`} prefetch={false}>下一页</Link> : <span aria-disabled="true">下一页</span>}
        </nav>}
      </section>
    </main>
    <SiteFooter />
    </div>
  </CatalogPresentation>;
}
