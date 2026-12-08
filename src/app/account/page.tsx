import { BrandLogo, BrandName } from "@/components/brand-logo";
import { QuickSearchTrigger } from "@/components/quick-search-link";
import { SiteFooter } from "@/components/site-footer";
import Link from "next/link";
import { Suspense } from "react";
import ArrowLeft from "kubai-icons-react/icons/arrow-left";
import { AccountControl } from "@/components/account/control";
import { ThemeControl } from "@/components/theme/theme-control";
import { readPublicCatalog } from "@/server/catalog/public-runtime";
import { runtimeCatalogEnabled } from "@/server/catalog/config";
import { connection } from "next/server";
import { AccountPage } from "@/components/account/page";

export const metadata = { title: "个人中心 | DeepSeek Harness 插件推荐" };

async function AccountWithCatalog() {
  if (runtimeCatalogEnabled()) await connection();
  const catalog = await readPublicCatalog();
  const knownPlugins = Object.fromEntries(catalog.publicCommunityPluginIds.map(id => [id, catalog.canonicalPluginId(id)]));
  return <AccountPage knownPlugins={knownPlugins} />;
}

export default function Page() {
  return <div className="site-shell">
    <a href="#main-content" className="skip-link">跳到主要内容</a>
    <header className="site-header account-header">
      <div className="container-width detail-header">
        <Link className="brand" href="/" aria-label="DeepSeek Harness 插件推荐 首页"><span className="brand-icon"><BrandLogo /></span><BrandName /></Link>
        <div className="header-actions">
          <QuickSearchTrigger />
          <Link className="back-link" href="/#plugins"><ArrowLeft size={18} variant="soft" trigger="none" aria-hidden="true" />返回目录</Link>
          <ThemeControl />
          <AccountControl location={{ kind: "account" }} />
        </div>
      </div>
    </header>
    <main id="main-content" className="container-width public-detail account-page">
      <h1 className="section-title">个人中心</h1>
      <p className="account-support-note"><Link href="/support#requests">帮助、反馈进度与个人数据申请</Link></p>
      <Suspense fallback={<p className="community-empty">正在读取账户状态…</p>}><AccountWithCatalog /></Suspense>
    </main>
    <SiteFooter />
  </div>;
}
