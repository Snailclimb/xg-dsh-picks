import { BrandLogo, BrandName } from "@/components/brand-logo";
import { QuickSearchTrigger } from "@/components/quick-search-link";
import { SiteFooter } from "@/components/site-footer";
import { ThemeControl } from "@/components/theme/theme-control";
import Link from "next/link";
import { Suspense } from "react";
import ArrowLeft from "kubai-icons-react/icons/arrow-left";
import { SubmitFeedback } from "@/components/submit-feedback";
import { readPublicCatalog } from "@/server/catalog/public-runtime";
import { brand } from "@/data/plugins";

export const metadata = { title: "提交插件与资料纠错 | " + brand.name };

export default async function SubmitPage({ searchParams }: PageProps<"/submit">) {
  const query = await searchParams;
  const plugin = query.type === "correction" && typeof query.plugin === "string"
    ? (await readPublicCatalog()).publicPlugin(query.plugin) : undefined;
  return <div className="site-shell">
    <a href="#main-content" className="skip-link">跳到主要内容</a>
    <header className="site-header"><div className="container-width detail-header">
      <Link href="/" className="brand" prefetch={false} aria-label={`${brand.name} 首页`}>
        <span className="brand-icon"><BrandLogo /></span><BrandName />
      </Link>
      <div className="header-actions">
        <QuickSearchTrigger />
        <Link href="/#plugins" className="back-link"><ArrowLeft size={18} variant="soft" trigger="none" aria-hidden="true" />返回目录</Link>
        <ThemeControl />
      </div>
    </div></header>
    <main id="main-content" className="container-width feedback-page">
      <Suspense fallback={<h1>提交插件</h1>}><SubmitFeedback plugin={plugin ? { id: plugin.id, name: plugin.name, repositoryUrl: plugin.repositoryUrl, sourceDocUrl: plugin.sourceDocUrl } : undefined} /></Suspense>
    </main>
    <SiteFooter />
  </div>;
}
