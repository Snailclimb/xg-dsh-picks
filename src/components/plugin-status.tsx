import Archive from "kubai-icons-react/icons/archive";
import Sparkles from "kubai-icons-react/icons/sparkles";
import FileCheck from "kubai-icons-react/icons/file-check";
import FileText from "kubai-icons-react/icons/file-text";
import Star from "kubai-icons-react/icons/star";
import type { CommunityFeed } from "@/lib/community";
import { formatCount } from "@/lib/metrics";

const markers = {
  editorial: { Icon: Sparkles, label: "编辑精选" },
  archive: { Icon: Archive, label: "仓库已归档" },
  checked: { Icon: FileCheck, label: "资料已核对" },
  listed: { Icon: FileText, label: "已收录" },
};

export function PluginStatus({ kind, plain }: { kind: keyof typeof markers; plain?: boolean }) {
  const { Icon, label } = markers[kind];
  return <span className="plugin-status" data-status={kind}>
    {!plain && <span aria-hidden="true"><Icon size={16} variant="color" trigger="none" /></span>}{label}
  </span>;
}

export function RatingStatus({ rating, detailed = false, plain }: {
  plain?: boolean;
  rating: CommunityFeed["rating"] | "loading" | "unavailable";
  detailed?: boolean;
}) {
  if (!detailed && (rating === "loading" || rating === "unavailable" || rating.average === null || rating.count === 0)) {
    return null;
  }
  if (rating === "loading") return <span className="plugin-status">评分加载中…</span>;
  if (rating === "unavailable") return <span className="plugin-status">评分暂不可用</span>;
  if (rating.average === null || rating.count === 0) return <span className="plugin-status">暂无评分</span>;

  return <span className="plugin-status plugin-score" data-detailed={detailed || undefined}>
    <span className="plugin-score-value">
      <span className="plugin-score-star" aria-hidden="true">{plain ? "★" : <Star size={16} variant="color" trigger="none" />}</span>
      <strong>{rating.average.toFixed(1)}</strong>
      <span>{detailed ? " / 5 分" : "分"}</span>
    </span>
    <span className="plugin-score-count">{formatCount(rating.count)} 人评价</span>
  </span>;
}
