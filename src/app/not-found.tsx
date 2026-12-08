import Link from "next/link";
import ArrowLeft from "kubai-icons-react/icons/arrow-left";
import Compass from "kubai-icons-react/icons/compass";
import { BrandLogo, BrandName } from "@/components/brand-logo";
import { SiteFooter } from "@/components/site-footer";
import { ThemeControl } from "@/components/theme/theme-control";
import { Button } from "@/components/ui/button";
import { brand } from "@/data/plugins";

export default function NotFound() {
  return <div className="site-shell">
    <a href="#main-content" className="skip-link">跳到主要内容</a>
    <header className="site-header">
      <div className="container-width detail-header">
        <Link className="brand" href="/" aria-label={`${brand.name} 首页`}>
          <span className="brand-icon"><BrandLogo /></span><BrandName />
        </Link>
        <div className="header-actions">
          <Link className="back-link" href="/#plugins"><ArrowLeft size={18} variant="soft" trigger="none" aria-hidden="true" />返回目录</Link>
          <ThemeControl />
        </div>
      </div>
    </header>
    <main id="main-content" className="container-width public-detail status-page">
      <section className="empty-state" aria-labelledby="not-found-title">
        <Compass size={44} variant="soft" trigger="none" aria-hidden="true" />
        <h1 id="not-found-title" className="section-title">找不到这个页面</h1>
        <p>链接可能已变更，或对应插件已被下架移除。</p>
        <Button asChild variant="outline">
          <Link href="/#plugins">浏览全部插件</Link>
        </Button>
      </section>
    </main>
    <SiteFooter />
  </div>;
}
