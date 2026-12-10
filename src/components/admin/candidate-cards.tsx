import Link from "next/link";
import { AdminCatalogIcon } from "./catalog-icon";
import { detailHref } from "@/lib/admin-list-path";
import { AdminBadge } from "./primitives";
import { CandidateRejectButton, CandidateSelection } from "./bulk-candidate-actions";
import type { CandidateCardRow } from "@/lib/candidate-pages";

const statusLabels: Record<string, string> = {
  pending: "待审", approved: "已批准", rejected: "已拒绝", "needs-info": "需补充",
};

export function CandidateCards({ rows, linkDetails = false, returnPath = "/admin/candidates" }: {
  rows: CandidateCardRow[];
  linkDetails?: boolean;
  returnPath?: string;
}) {
  return <div className="admin-catalog-grid">{rows.map(row => {
    const repository = row.repository.replace(/^https?:\/\/github\.com\//i, "");
    const summary = row.summary || "尚无摘要，审核时可查看仓库文档。";
    const canReject = linkDetails && (row.reviewStatus === "pending" || row.reviewStatus === "needs-info") && typeof row.version === "number";
    return <article className="admin-catalog-card" id={linkDetails ? "candidate-" + row.candidateId : undefined} key={row.candidateId}>
      <div className="admin-catalog-card-head">
        <AdminCatalogIcon id={row.pluginId || row.candidateId} category="interface" repositoryUrl={row.repository} avatarSrc={row.avatarSrc} />
        <div><h2>{linkDetails ? <Link href={detailHref("/admin/candidates", row.candidateId, returnPath)}>{repository.split("/").at(-1) || "待确认仓库"}</Link> : repository}</h2><p className="admin-meta">{repository}</p></div>
        <AdminBadge tone={row.reviewStatus === "approved" ? "success" : row.reviewStatus === "rejected" ? "danger" : "warning"}>
          {statusLabels[row.reviewStatus] ?? row.reviewStatus}
        </AdminBadge>
      </div>
      {summary.length > 100 ? <details className="admin-candidate-summary">
        <summary><span className="admin-catalog-summary admin-candidate-summary-preview">{summary}</span><span className="admin-candidate-summary-toggle"><span>展开摘要</span><span>收起摘要</span></span></summary>
        <p className="admin-catalog-summary">{summary}</p>
      </details> : <p className="admin-catalog-summary">{summary}</p>}
      {row.subpath && <p className="admin-meta">子路径：{row.subpath}</p>}
      <div className="admin-catalog-tags"><span>{row.repositoryMetrics ? `★ ${row.repositoryMetrics.stars.toLocaleString("zh-CN")} Star` : "Star 待获取"}</span>{row.reviewedAt && <span>审核于 {row.reviewedAt}</span>}</div>
      <footer>
        <div className="admin-candidate-card-meta">
          {canReject && <CandidateSelection candidateId={row.candidateId} name={repository} />}
          <span className="admin-meta">{row.pluginId ? "已关联插件" : "尚未收录"}</span>
        </div>
        {linkDetails && (
          <div className="admin-candidate-card-actions">
            {canReject && <CandidateRejectButton candidateId={row.candidateId} version={row.version!} name={repository} />}
            <Link className="admin-button-link" href={detailHref("/admin/candidates", row.candidateId, returnPath)}>
              {row.reviewStatus === "pending" || row.reviewStatus === "needs-info" ? "去审核" : "查看结果"} <span aria-hidden="true">→</span>
            </Link>
          </div>
        )}
      </footer>
    </article>;
  })}</div>;
}
