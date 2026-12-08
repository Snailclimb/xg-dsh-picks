import { BrandLogo, BrandName } from "@/components/brand-logo";
import { QuickSearchTrigger } from "@/components/quick-search-link";
import { SiteFooter } from "@/components/site-footer";
import Link from "next/link";
import ArrowLeft from "kubai-icons-react/icons/arrow-left";
import { SupportRequests } from "@/components/account/support-requests";
import { ThemeControl } from "@/components/theme/theme-control";
import styles from "../faq/page.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "帮助、隐私与社区规则 | DeepSeek Harness 插件推荐" };

export default function SupportPage() {
  const address = process.env.SUPPORT_CONTACT_EMAIL?.trim();
  const email = address && /^[a-zA-Z0-9._+-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(address) ? address : null;
  return <div className={styles.surface}>
    <a href="#main-content" className="skip-link">跳到主要内容</a>
    <header className="site-header"><div className="container-width detail-header">
      <Link href="/" className="brand" aria-label="DeepSeek Harness 插件推荐 首页"><span className="brand-icon"><BrandLogo /></span><BrandName /></Link>
      <div className="header-actions">
        <QuickSearchTrigger />
        <Link href="/#plugins" className="back-link"><ArrowLeft size={18} variant="soft" trigger="none" aria-hidden="true" />返回目录</Link>
        <Link href="/account" className="back-link">个人中心</Link>
        <ThemeControl />
      </div>
    </div></header>
    <main id="main-content" className={`container-width ${styles.layout}`}>
      <header className={styles.heading}>
        <h1>帮助、隐私与社区规则</h1>
        <div className="support-quick-links">
          <a href="#requests">发起求助</a>
          <a href="#my-records">查看我的记录</a>
        </div>
      </header>
      <nav className={styles.contents} aria-label="本页目录"><ul>
        <li><a href="#requests">联系维护者</a></li>
        <li><a href="#privacy">隐私与数据</a></li>
        <li><a href="#rules">社区规则</a></li>
      </ul></nav>
      <article className={styles.article}>
        <section id="requests">
          <h2>联系维护者</h2>
          <p>遇到站点问题或想处理个人数据，可以通过下方表单联系维护者。进度与回复在本页查看。插件资料问题请优先用详情页的「资料纠错与使用反馈」。使用方法见 <Link href="/guide">使用指南</Link>和<Link href="/faq">常见问题</Link>。</p>
          <aside className={styles.note} aria-label="未登录求助方式">
            <h3>无法登录时的求助方式</h3>
            {email ? (
              <p>未登录状态下，可直接发邮件至 <a href={`mailto:${email}`}>{email}</a> 联系维护者。请先描述遇到的问题（如账号停用或授权失败），维护者会说明如何核验账号归属。</p>
            ) : (
              <p>当前站点尚未配置未登录直连邮箱（<code>SUPPORT_CONTACT_EMAIL</code>）。如果因授权失败无法登录，请先确认网络或切换登录方式后重试；站点配置求助邮箱后会在此直接展示。</p>
            )}
          </aside>
          <SupportRequests />
        </section>
        <section id="privacy">
          <h2>隐私与数据</h2>
          <ul>
            <li>本站在公开目录、插件详情等页面使用百度统计了解浏览量和访问来源。百度统计会接收访问数据，并可能使用 Cookie 区分访客。</li>
            <li>浏览公开目录无需登录。站点使用按日期计算的访客摘要去重统计插件浏览。通过订阅号登录时，本站使用你在该公众号的用户标识（OpenID）识别账号。GitHub 登录会为本站提供账户标识和可用的资料，如显示名、头像及邮箱。本站用会话 Cookie 维持登录，登录凭据不公开；OAuth 令牌在数据库中加密保存。会话记录可包含 IP 地址和浏览器信息，用于登录与防滥用。</li>
            <li>本站保存收藏、评分、评论和回复、点赞、已读状态、举报、反馈及采纳记录，用来提供社区功能、推送站内更新和处理滥用。评论和公开讨论资料可被访问者看到；评分用于计算公开汇总。收藏、站内消息、举报及求助内容不在公开页面展示，授权维护者可处理用户反馈与社区违规。</li>
            <li>登录后可删除个人评论、管理收藏，也可通过上方表单申请查询、更正或删除个人数据。删除账号会移除登录资料及关联的私有记录，清空评论内容并保留回复所需的匿名占位。其他用户引用的文字不会随之修改。必要的处理审计和既有备份不随当前数据库同步清除。</li>
            <li>打开 GitHub、npm 等外部链接后，外部网站按各自规则处理数据。插件的运行权限与数据行为由插件自身决定，安装前请查看作者说明。</li>
          </ul>
        </section>
        <section id="rules">
          <h2>社区规则</h2>
          <ul>
            <li>围绕插件版本、运行环境和使用体验讨论。可以发表负面评价；请说明能核实的问题。</li>
            <li>请勿发布垃圾推广、骚扰、人身攻击、冒充内容，或公开他人的隐私、凭据和不宜分享的日志。</li>
            <li>可用评论旁的举报功能提交违规内容。维护者可隐藏违规评论，严重或反复滥用可停用账号。有异议可通过本页申请复核。</li>
          </ul>
        </section>
      </article>
    </main>
    <SiteFooter />
  </div>;
}
