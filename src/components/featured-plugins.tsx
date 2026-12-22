import { useState } from "react";
import Link from "next/link";
import ArrowRight from "kubai-icons-react/icons/arrow-right";
import TrendingUp from "kubai-icons-react/icons/trending-up";
import { pluginHref } from "@/lib/plugin-links";
import { formatCount } from "@/lib/metrics";
import { featuredPreviewSize, type FeaturedCard } from "@/lib/home-directory";
import { AuthorHoverCard } from "./author-hover-card";
import { PluginIcon } from "./plugin-icon";
import { DirectoryStar } from "./directory-plugin-card";
import { DisclosureChevron } from "./ui/disclosure-chevron";
import { Button } from "./ui/button";

const recommendations: Partial<Record<string, { task: string; reason: string; condition: string }>> = {
  "featherhunter-dsh-prompt": {
    task: "复用常用提示词",
    reason: "把周报、改稿等常用要求存成模板，下次用 /prompt 调出来再改。",
    condition: "Web 和 Desktop 的安装配置不同，两边装完都要重启。",
  },
  "dream-num-dsh-univer-office": {
    task: "在 DSH 里核对办公文档改动",
    reason: "直接预览文档、表格和幻灯片，先审查 Agent 改过的内容再合入。",
    condition: "适用于 DSH Web，部分渲染功能需要 Chromium 系浏览器。",
  },
  "shaobeichen-dsh-pocket": {
    task: "在手机上接着电脑的会话",
    reason: "用手机浏览器接着追问电脑上还没跑完的任务。",
    condition: "适用于 DSH Web。开放公网访问时先设密码，用完关闭。",
  },
  "bowenliang123-dsh-context": {
    task: "查哪一步撑大了上下文",
    reason: "按请求查看工具结果、提示词等内容各占多少空间，定位用量突增的那一步。",
    condition: "适用于 DSH Web，需核对 Node.js 和 DSH 版本。",
  },
  "woniuniuniu-dsh-media-desk": {
    task: "把视频选题做成口播稿和分镜",
    reason: "脚本、分镜和封面材料放在同一个工作台，改稿时能一起对照。",
    condition: "生成图片需要配置图片 API 或兼容的 DSH 生图工具。",
  },
  "op7418-dsh-guizang-design": {
    task: "把同一篇文章做成多种版式",
    reason: "网页、组图和公众号封面可以沿用同一套字体与配色。",
    condition: "卡片出图需要 Playwright Chromium，网页导出 PDF 或长图需要 Chrome。",
  },
  "poco-ai-agentero-dsh-plugin": {
    task: "边读论文边向 Agent 提问",
    reason: "划选 PDF 原句提问，读完还能整理引用和结论。",
    condition: "需要 Agentero CLI 和 Vault。扫描件要先在 Agentero 桌面版做 OCR。",
  },
  "backnotprop-plannotator-dsh": {
    task: "给 Agent 的执行计划加批注",
    reason: "把问题留在计划的具体段落，等 Agent 修订后再批准执行。",
    condition: "按实际 DSH profile 安装，从 DSH 的计划模式发起评审。",
  },
};

function FeaturedStars({ stars, subpath }: Pick<FeaturedCard, "stars" | "subpath">) {
  if (stars === undefined) return null;
  return <span className="card-metric">
    <DirectoryStar />
    <span>{subpath ? "宿主 Star" : "Star"} <strong>{formatCount(stars)}</strong></span>
  </span>;
}

export function FeaturedPlugins({ featured, total, search, onViewAll, onOpenPlugin }: {
  featured: readonly FeaturedCard[];
  total: number;
  search: string; onViewAll: () => void; onOpenPlugin: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!featured.length) return null;
  const visible = expanded ? featured : featured.slice(0, featuredPreviewSize);
  return (
    <section className="featured-section" aria-labelledby="featured-title">
      <div className="section-head">
        <h2 id="featured-title" className="section-title">精选插件 <span className="featured-count">{total} 款</span></h2>
        <div className="featured-actions">
          <Link href="/trending" className="featured-trending-link" data-kubai-trigger>
            <TrendingUp size={16} variant="color" color="var(--accent)" trigger="parent" aria-hidden="true" />
            <span>本周上升榜</span>
          </Link>
          {featured.length > featuredPreviewSize && (
            <Button variant="ghost" className="featured-toggle" aria-expanded={expanded}
              aria-controls="featured-grid" onClick={() => setExpanded(value => !value)}>
              {expanded ? "收起精选" : `展开其余 ${total - featuredPreviewSize} 款`}
              <DisclosureChevron />
            </Button>
          )}
          <Button variant="link" className="section-link" onClick={onViewAll}>查看全部精选</Button>
        </div>
      </div>
      <div id="featured-grid" className="feature-grid" data-count={visible.length}>
        {visible.map((plugin) => {
          const recommendation = recommendations[plugin.id];
          return (
            <article className="feature-card" data-category={plugin.category} key={plugin.id}>
              <div className="feature-body">
                <div className="feature-title-row">
                  <PluginIcon id={plugin.id} category={plugin.category} repositoryUrl={plugin.repositoryUrl} />
                  <div className="feature-identity">
                    <h3>
                      <Link className="feature-link" href={pluginHref(plugin.id, search)} prefetch={false} onNavigate={onOpenPlugin}>
                        {plugin.name}
                        <ArrowRight size={18} variant="soft" trigger="none" aria-hidden="true" />
                      </Link>
                    </h3>
                    <AuthorHoverCard plugin={plugin} />
                  </div>
                </div>
                {recommendation ? (
                  <div className="feature-copy">
                    <p className="feature-task">{recommendation.task}</p>
                    <p>{recommendation.reason}</p>
                    <p className="feature-condition"><strong>安装前</strong> {recommendation.condition}</p>
                  </div>
                ) : (
                  <p className="feature-summary">{plugin.shortDescription || plugin.summary}</p>
                )}
                <div className="feature-meta">
                  <ul className="plugin-tags" aria-label="插件分类"><li className="plugin-category">{plugin.categoryLabel}</li></ul>
                  <FeaturedStars stars={plugin.stars} subpath={plugin.subpath} />
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
