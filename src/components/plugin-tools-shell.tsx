import type { ReactNode } from "react";
import Link from "next/link";
import { DirectoryReturn } from "./directory-return";
import ArrowLeft from "kubai-icons-react/icons/arrow-left";
import { BrandLogo, BrandName } from "./brand-logo";
import { QuickSearchTrigger } from "./quick-search-link";
import { SiteFooter } from "./site-footer";
import { ThemeControl } from "./theme/theme-control";

export function PluginToolsShell({ children, directorySearch }: { children: ReactNode; directorySearch?: string }) {
  return <div id="top" className="site-shell tools-shell"><a className="skip-link" href="#main-content">跳到主要内容</a><header className="site-header"><div className="container-width detail-header">
    <Link className="brand" href="/" aria-label="DeepSeek Harness 插件推荐首页"><span className="brand-icon"><BrandLogo /></span><BrandName /></Link>
    <div className="header-actions"><QuickSearchTrigger />{directorySearch !== undefined ? <DirectoryReturn search={directorySearch} /> : <Link className="back-link" href="/#plugins"><ArrowLeft size={16} trigger="none" aria-hidden="true" />返回目录</Link>}<ThemeControl /></div>
  </div></header><main id="main-content"><div className="container-width public-detail plugin-tools">{children}</div></main><SiteFooter /></div>;
}
