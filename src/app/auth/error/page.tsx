import Link from "next/link";
import ArrowLeft from "kubai-icons-react/icons/arrow-left";
import CircleAlert from "kubai-icons-react/icons/circle-alert";
import { AuthErrorActions } from "@/components/account/auth-error-actions";
import { BrandLogo, BrandName } from "@/components/brand-logo";
import { SiteFooter } from "@/components/site-footer";
import { ThemeControl } from "@/components/theme/theme-control";
import { brand } from "@/data/plugins";

export const dynamic = "force-dynamic";

function supportEmail() {
  const address = process.env.SUPPORT_CONTACT_EMAIL?.trim();
  return address && /^[a-zA-Z0-9._+-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(address) ? address : null;
}

export default async function LoginErrorPage({ searchParams }: {
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  const params = await searchParams;
  const suspended = params.error === "ACCOUNT_SUSPENDED";
  const busy = params.error === "AUTH_TRANSITION_BUSY";
  const email = supportEmail();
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
      <section className="empty-state" aria-labelledby="auth-error-title">
        <CircleAlert size={44} variant="soft" trigger="none" aria-hidden="true" />
        <h1 id="auth-error-title" className="section-title">{suspended ? "账号已停用" : "登录未完成"}</h1>
        <p>
          {suspended
            ? "该账号已停用，无法登录或绑定。请联系维护者核验并申请恢复。"
            : busy ? <>这个浏览器还有一次登录或退出正在处理。请稍后查看<Link href="/account">个人中心</Link>，如果仍未登录，再点「重新登录」。</>
            : "授权未完成或已过期。可以直接重试登录，完成后会尽量回到刚才的页面。"}
        </p>
        {email ? (
          <p className="account-support-note">
            仍无法登录？未登录状态下可直接发邮件至 <a href={`mailto:${email}`}>{email}</a> 联系维护者，或查看<Link href="/support#requests">帮助与隐私页</Link>。
          </p>
        ) : (
          <p className="account-support-note">
            当前站点尚未配置未登录求助邮箱，如重试仍失败请稍后再试，或查看<Link href="/support#requests">帮助与隐私页</Link>了解可用渠道。
          </p>
        )}
        <AuthErrorActions suspended={suspended} supportEmail={email} />
      </section>
    </main>
    <SiteFooter />
  </div>;
}
