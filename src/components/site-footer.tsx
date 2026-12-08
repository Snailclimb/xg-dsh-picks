import Link from "next/link";
import BookOpen from "kubai-icons-react/icons/book-open";
import ChevronsUp from "kubai-icons-react/icons/chevrons-up";
import CircleHelp from "kubai-icons-react/icons/circle-help";
import ShieldCheck from "kubai-icons-react/icons/shield-check";
import { brand } from "@/data/plugins";
import { BrandLogo, BrandName } from "./brand-logo";

export function SiteFooter({ home = false }: { home?: boolean }) {
  return (
    <footer className="site-footer">
      <div className="container-width footer-inner">
        <div className="footer-identity">
          {home ? (
            <a className="brand" href="#top" aria-label={`${brand.name} 首页`}>
              <span className="brand-icon"><BrandLogo /></span>
              <BrandName />
            </a>
          ) : (
            <Link className="brand" href="/" prefetch={false} aria-label={`${brand.name} 首页`}>
              <span className="brand-icon"><BrandLogo /></span>
              <BrandName />
            </Link>
          )}
          <p>社区独立维护，与 DeepSeek 官方无隶属关系。</p>
        </div>
        <nav className="footer-nav" aria-label="页脚导航">
          <Link id={home ? "guide" : undefined} href="/guide" className="back-link">
            <BookOpen size={18} variant="color" color="var(--blue-11)" trigger="parent" aria-hidden="true" />使用指南
          </Link>
          <Link href="/faq" className="back-link">
            <CircleHelp size={18} variant="color" color="var(--violet-11)" trigger="parent" aria-hidden="true" />常见问题
          </Link>
          <Link href="/support" className="back-link">
            <ShieldCheck size={18} variant="color" color="var(--teal-11)" trigger="parent" aria-hidden="true" />帮助与隐私
          </Link>
          <a href="#top" className="back-top">
            回到顶部<ChevronsUp size={18} variant="color" color="var(--accent)" trigger="parent" aria-hidden="true" />
          </a>
        </nav>
      </div>
    </footer>
  );
}
