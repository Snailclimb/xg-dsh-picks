import { BrandLogo, BrandName } from "@/components/brand-logo";
import { QuickSearchTrigger } from "@/components/quick-search-link";
import { SiteFooter } from "@/components/site-footer";
import { harnessGuide, publicMetadata } from "@/lib/public-site";
import Link from "next/link";
import ArrowLeft from "kubai-icons-react/icons/arrow-left";
import { brand, guides } from "@/data/plugins";
import { ThemeControl } from "@/components/theme/theme-control";
import styles from "../faq/page.module.css";

export const metadata = {
  ...publicMetadata("/guide"),
  title: "使用指南 | " + brand.name,
  description: "了解如何查找和安装插件，以及使用收藏、消息、评分和反馈。",
};

const topics = [
  { id: "find", title: "查找与安装" },
  { id: "favorites", title: "收藏插件" },
  { id: "updates", title: "消息与更新" },
  { id: "community", title: "评分与讨论" },
  { id: "feedback", title: "提交与反馈" },
] as const;

export default function GuidePage() {
  return <div className={styles.surface}>
    <a href="#main-content" className="skip-link">跳到主要内容</a>
    <header className="site-header"><div className="container-width detail-header">
      <Link href="/" className="brand" aria-label={brand.name + " 首页"}><span className="brand-icon"><BrandLogo /></span><BrandName /></Link>
      <div className="header-actions">
        <QuickSearchTrigger />
        <Link href="/#plugins" className="back-link"><ArrowLeft size={18} variant="soft" trigger="none" aria-hidden="true" />返回目录</Link>
        <ThemeControl />
      </div>
    </div></header>
    <main id="main-content" className={`container-width ${styles.layout}`}>
      <header className={styles.heading}><h1>使用指南</h1></header>
      <nav aria-labelledby="guide-contents" className={styles.contents}>
        <p id="guide-contents">本页目录</p>
        <ul>{topics.map(({ id, title }) => <li key={id}><a href={`#${id}`}>{title}</a></li>)}</ul>
      </nav>
      <article className={styles.article} aria-label="使用指南正文">
        <section id="find" aria-labelledby="find-title" tabIndex={-1}>
          <h2 id="find-title">查找与安装</h2>
          <p>如果你刚接触 DeepSeek Harness，可以先阅读 JavaGuide 的 <a href={harnessGuide.url} target="_blank" rel="noopener noreferrer">{harnessGuide.title}</a>，再回到这里挑选合适的插件。</p>
          {guides.map(guide => <div className={styles.guideStep} key={guide.id}><h3>{guide.title}</h3><p>{guide.body}</p></div>)}
          <p>详情页的「安装前须知」列出前置条件、已知限制和可用的安装命令。命令不可用时，请参阅作者文档。</p>
          <p><Link href="/trending">本周上升榜</Link>按两个相邻 7 天的 npm 下载增量排名，可按任务分类查看。</p>
          <p>在目录中打开「插件对比」，选择 2–3 个插件即可对照运行入口、接入说明和安装要求。对比链接可以直接分享给他人。</p>
          <p><Link href="/#plugins">浏览插件目录</Link></p>
        </section>
        <section id="favorites" aria-labelledby="favorites-title" tabIndex={-1}>
          <h2 id="favorites-title">收藏插件</h2>
          <p>在插件卡片或详情页选择收藏，登录后可在不同设备查看；个人中心的「我的收藏」可查看或取消收藏。</p>
          <p>如果浏览器中有尚未导入的本机收藏，登录后可在「我的收藏」中选择导入。</p>
          <p>在「管理插件清单」中从收藏创建清单，调整顺序并填写选用理由。新清单仅自己可见，开启链接分享后访客可以查看。撤销分享会使原链接失效。</p>
          <p><Link href="/account?tab=favorites">查看我的收藏</Link></p>
        </section>
        <section id="updates" aria-labelledby="updates-title" tabIndex={-1}>
          <h2 id="updates-title">消息与更新</h2>
          <p>收藏插件后，符合条件的版本更新、公告与新评论会出现在消息中心；收到回复或评论获赞时也会提醒。</p>
          <p>消息可逐条标为已读，也可将当前已加载的消息批量标为已读。较早的消息可通过「加载更多」查看。</p>
          <p><Link href="/account?tab=notifications">打开消息中心</Link></p>
        </section>
        <section id="community" aria-labelledby="community-title" tabIndex={-1}>
          <h2 id="community-title">评分与讨论</h2>
          <p>登录后，在插件详情页点击星星即可保存或修改评分，也可以撤销评分。评论区支持发表评论、回复和点赞。</p>
          <p>个人中心可查看自己的评分和评论。评分与仓库 Star 的区别见<Link href="/faq#ratings">常见问题</Link>。</p>
        </section>
        <section id="feedback" aria-labelledby="feedback-title" tabIndex={-1}>
          <h2 id="feedback-title">提交与反馈</h2>
          <p>可以<Link href="/submit">推荐新插件</Link>，也可以在插件详情页的「来源与维护」中提交资料纠错或使用反馈。提供版本、环境和操作步骤有助于核对。</p>
          <p>了解<Link href="/faq#accepted-feedback">反馈采纳与贡献等级</Link>，或到<Link href="/support#requests">帮助与隐私</Link>查看反馈进度、联系维护者。</p>
        </section>
      </article>
    </main>
    <SiteFooter />
  </div>;
}
