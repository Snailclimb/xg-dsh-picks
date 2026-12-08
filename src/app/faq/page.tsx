import { BrandLogo, BrandName } from "@/components/brand-logo";
import { QuickSearchTrigger } from "@/components/quick-search-link";
import { SiteFooter } from "@/components/site-footer";
import { ThemeControl } from "@/components/theme/theme-control";
import { publicMetadata } from "@/lib/public-site";
import Link from "next/link";
import type { ReactNode } from "react";
import ArrowLeft from "kubai-icons-react/icons/arrow-left";
import { ContributionBadge } from "@/components/community/contribution-badge";
import { PluginStatus } from "@/components/plugin-status";
import { brand } from "@/data/plugins";
import { activeContributionMinimum, contributionLabels, type ContributionLevel } from "@/lib/contributions";
import styles from "./page.module.css";

export const metadata = {
  ...publicMetadata("/faq"),
  title: "常见问题 | " + brand.name,
  description: "了解 DeepSeek Harness 插件推荐 的目录排序、收录日期、贡献等级、插件标识和评分口径。",
};

const topics = [
  { id: "plugin-labels", title: "插件标识" },
  { id: "ratings", title: "评分与 Star" },
  { id: "directory-ranking", title: "目录排序" },
  { id: "contributions", title: "贡献等级" },
  { id: "accepted-feedback", title: "反馈采纳" },
] as const;

const levels: { level: ContributionLevel; requirement: ReactNode }[] = [
  { level: 1, requirement: "注册账号后获得。" },
  { level: 2, requirement: "首次有效贡献被采纳后自动获得。" },
  { level: 3, requirement: <>累计至少 <strong>{activeContributionMinimum.records} 次采纳</strong>，且覆盖至少 <strong>{activeContributionMinimum.plugins} 个插件</strong>，自动升级。</> },
  { level: 4, requirement: "管理员核对持续、高质量贡献的依据后确认。" },
];

const acceptedContributions = [
  ["submission", "推荐的新插件通过审核并正式收录。"],
  ["correction", "安装命令、版本或费用等资料根据你提供的依据完成修正。"],
  ["problem_report", "问题已按你提供的版本、环境和步骤核实并复现。"],
  ["usage_experience", "包含版本、环境和操作步骤的经验经编辑核对后获得采用。"],
] as const;

const statuses = [
  ["listed", "插件已进入 DeepSeek Harness 插件推荐 的公开目录。"],
  ["editorial", "编辑为具体使用场景推荐的插件。推荐理由见首页精选区。"],
  ["checked", "编辑在标注日期核对了条目引用的公开资料。核对范围和日期见「来源与维护」。"],
  ["archive", "项目仓库已在 GitHub 归档，处于只读状态。"],
] as const;

export default function FaqPage() {
  return <div className={styles.surface}>
    <a href="#main-content" className="skip-link">跳到主要内容</a>
    <header className="site-header">
      <div className="container-width detail-header">
        <Link href="/" className="brand" aria-label={brand.name + " 首页"}>
          <span className="brand-icon"><BrandLogo /></span>
          <BrandName />
        </Link>
        <div className="header-actions">
          <QuickSearchTrigger />
          <Link href="/#plugins" className="back-link"><ArrowLeft size={18} variant="soft" trigger="none" aria-hidden="true" />返回目录</Link>
          <ThemeControl />
        </div>
      </div>
    </header>
    <main id="main-content" className={`container-width ${styles.layout}`}>
      <header className={styles.heading}>
        <h1>常见问题</h1>
      </header>
      <nav aria-labelledby="faq-contents" className={styles.contents}>
        <p id="faq-contents">本页目录</p>
        <ul>
          {topics.map(({ id, title }) => <li key={id}><a href={`#${id}`}>{title}</a></li>)}
        </ul>
      </nav>
      <article className={styles.article} aria-label="常见问题正文">
        <section id="plugin-labels" aria-labelledby="plugin-labels-title" tabIndex={-1}>
          <h2 id="plugin-labels-title">插件标识</h2>
          <table className={styles.table} aria-label="插件标识及含义">
            <thead><tr><th scope="col">标识</th><th scope="col">含义</th></tr></thead>
            <tbody>
              {statuses.map(([kind, detail]) => <tr key={kind}>
                <th scope="row"><PluginStatus kind={kind} /></th>
                <td>{detail}</td>
              </tr>)}
            </tbody>
          </table>
          <p>插件图标使用已核实来源的作者 Logo，或用代表性图形提示插件用途。类别标签可用于浏览和筛选。查找和安装步骤见<Link href="/guide#find">使用指南</Link>。</p>
          <p>插件安全性需要结合实际版本、安装来源和运行权限判断。兼容条件和费用以作者文档为准。</p>
        </section>

        <section id="ratings" aria-labelledby="ratings-title" tabIndex={-1}>
          <h2 id="ratings-title">评分与 Star</h2>
          <dl className={styles.definitions}>
            <div>
              <dt>社区评分</dt>
              <dd>本站用户对单个插件提交的 1 至 5 分评分的平均值。每个账号的最新评分计入一次。</dd>
            </div>
            <div>
              <dt>仓库 Star</dt>
              <dd>来自 GitHub，统计范围是整个仓库。多个插件来自同一仓库时，显示同一个仓库的 Star 数。</dd>
            </div>
          </dl>
        </section>

        <section id="directory-ranking" aria-labelledby="directory-ranking-title" tabIndex={-1}>
          <h2 id="directory-ranking-title">目录排序</h2>
          <h3>「综合」如何排序？</h3>
          <p>热度占 45%、维护活跃度占 35%、收录新鲜度占 20%。热度参考仓库 Star 和近 30 天 npm 下载，活跃度参考最近推送时间。子目录插件的仓库指标会降低权重，已归档项目也会降权。</p>
          <p>搜索时优先匹配插件名称。精选不加分、不置顶，仍保留在完整目录中；社区评分暂不参与排序。</p>

          <h3>「最新收录」按什么日期排序？</h3>
          <p>按收录日期从新到旧排列，同日顺序固定，缺失日期排最后。日期按北京时间记录；历史条目缺少首次收录记录时，用批准审核日期近似代替。</p>
          <p>资料修改、指标刷新、重新审核或重新上架，都不会重置已固定的收录日期。</p>
          <p><Link href="/?sort=newest#plugins">查看最新收录的插件</Link></p>
        </section>

        <section id="contributions" aria-labelledby="contributions-title" tabIndex={-1}>
          <h2 id="contributions-title">贡献等级</h2>
          <p>用户名旁的叶子标记当前贡献等级。审核和发布权限由后台角色单独授予。</p>
          <table className={styles.table} aria-label="各贡献等级的获得条件">
            <thead><tr><th scope="col">等级</th><th scope="col">获得条件</th></tr></thead>
            <tbody>
              {levels.map(({ level, requirement }) => <tr key={level}>
                <th scope="row"><ContributionBadge level={level} size={24} /></th>
                <td>{requirement}</td>
              </tr>)}
            </tbody>
          </table>
          <aside className={styles.note} aria-labelledby="suite-count-title">
            <h3 id="suite-count-title">套件如何计数？</h3>
            <p>同一套件及归并到它的功能合计覆盖一个插件。例如，同一套件的 3 条反馈被采纳，计为 3 次采纳、覆盖 1 个插件。</p>
          </aside>
          <p><Link href="/account?tab=contributions">查看我的采纳记录</Link></p>
        </section>

        <section id="accepted-feedback" aria-labelledby="accepted-feedback-title" tabIndex={-1}>
          <h2 id="accepted-feedback-title">反馈采纳</h2>
          <p>以下反馈经过核对和采纳后才计入贡献。可核实的负面反馈也适用。</p>
          <dl className={styles.definitions}>
            {acceptedContributions.map(([kind, detail]) => <div key={kind}>
              <dt>{contributionLabels[kind]}</dt>
              <dd>{detail}</dd>
            </div>)}
          </dl>
          <p>浏览、签到、收藏和单纯评分都不计入贡献。</p>
          <p><Link href="/submit">提交新插件</Link>，或在插件详情的「来源与维护」中选择「资料纠错与使用反馈」。</p>
        </section>
      </article>
    </main>
    <SiteFooter />
  </div>;
}
