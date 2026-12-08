import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminPageHead } from "@/components/admin/chrome";
import { CandidateReviewForm } from "@/components/admin/candidate-review";
import { adminPageIdentity } from "@/server/admin/page";
import { getCandidate, getPlugin } from "@/server/catalog/store";
import { safeAdminListPath } from "@/server/admin/nav";

export const dynamic = "force-dynamic";

const labels: Record<string, string> = { pending: "待审", approved: "已批准", "needs-info": "需补充", rejected: "已拒绝" };

export default async function CandidateDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ return?: string | string[] }>;
}) {
  const identity = await adminPageIdentity();
  if (!identity) return null;
  const { id } = await params;
  const query = await searchParams;
  const returnPath = safeAdminListPath(typeof query.return === "string" ? query.return : null, "/admin/candidates");
  const listHref = returnPath.split("?")[0] === "/admin/candidates" ? returnPath + "#candidate-" + encodeURIComponent(id) : returnPath;
  const candidate = await getCandidate(id);
  if (!candidate) notFound();
  const metrics = candidate.repositoryMetrics;
  const latestReview = candidate.reviews[0];
  const pluginHref = candidate.pluginId ? "/admin/plugins/" + encodeURIComponent(candidate.pluginId) : null;
  const linkedPlugin = identity.role === "admin" && candidate.status === "approved" && candidate.pluginId
    ? await getPlugin(candidate.pluginId)
    : null;
  const canReopen = identity.role === "admin" && (candidate.status === "rejected" ||
    (candidate.status === "approved" && linkedPlugin?.baseline?.publicationStatus !== "published" &&
      !linkedPlugin?.published && candidate.activeDraft?.state !== "frozen"));
  return (
    <>
      <AdminPageHead title="插件审核" subtitle={candidate.identity.repositoryUrl?.split("/").at(-1) ?? candidate.candidateId} actions={<Link className="admin-link" href={listHref}>返回候选列表</Link>} />
      <div className="admin-grid-2">
        <section className="admin-card">
          <h2 className="admin-card-title">候选资料</h2>
          <dl className="admin-detail">
            <dt>状态</dt><dd>{labels[candidate.status] ?? candidate.status}</dd>
            <dt>仓库</dt><dd>{candidate.identity.repositoryUrl ? <a className="admin-link" href={candidate.identity.repositoryUrl} target="_blank" rel="noopener noreferrer">{candidate.identity.repositoryUrl.replace("https://github.com/", "")}</a> : "待确认"}</dd>
            {candidate.identity.subpath && <><dt>子路径</dt><dd>{candidate.identity.subpath}</dd></>}
            <dt>仓库 Star</dt><dd>{metrics ? metrics.stars.toLocaleString("zh-CN") : "待获取"}{metrics?.archived ? "（已归档）" : ""}</dd>
            {candidate.npmPackages.length > 0 && <><dt>npm</dt><dd>{candidate.npmPackages.join("、")}</dd></>}
            {candidate.summary && <><dt>摘要</dt><dd>{candidate.summary}</dd></>}
          </dl>
          <details className="admin-editor-more">
            <summary>来源和采集信息</summary>
            <dl className="admin-detail">
              <dt>仓库 ID</dt><dd>{candidate.identity.repoId ?? "—"}</dd>
              <dt>最近推送</dt><dd>{metrics?.repositoryPushedAt?.slice(0, 10) ?? "—"}</dd>
              <dt>许可证</dt><dd>{metrics?.license || "—"}</dd>
              <dt>指标采集时间</dt><dd>{metrics ? metrics.observedAt.slice(0, 19).replace("T", " ") + " UTC" : "—"}</dd>
              <dt>来源</dt><dd>{(candidate.origins as { source?: string }[]).map((origin) => origin.source).filter(Boolean).join("、") || "—"}</dd>
            </dl>
          </details>
        </section>
        <section className="admin-card">
          <h2 className="admin-card-title">审核决定</h2>
          {latestReview && <p className="admin-meta">最近一次审核 · {labels[latestReview.status] ?? latestReview.status}{latestReview.reason ? ` · ${latestReview.reason}` : ""}</p>}
          {candidate.status === "approved" && pluginHref && <Link className="admin-button-link" href={pluginHref}>编辑插件</Link>}
          <CandidateReviewForm key={candidate.version} candidate={{
            candidateId: candidate.candidateId,
            identity: candidate.identity,
            npmPackages: candidate.npmPackages,
            pluginId: candidate.pluginId,
            status: candidate.status,
            version: candidate.version,
          }} canReopen={canReopen} />
        </section>
      </div>
      {candidate.reviews.length > 1 && (
        <details className="admin-card admin-editor-disclosure admin-mt">
          <summary>更早的审核记录</summary>
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead><tr><th>状态</th><th>理由</th><th>操作者</th><th>时间</th></tr></thead>
              <tbody>
                {candidate.reviews.slice(1).map((review) => (
                  <tr key={review.id}>
                    <td>{labels[review.status] ?? review.status}</td>
                    <td>{review.reason || "—"}</td>
                    <td>{review.actorName ?? "—"}</td>
                    <td>{review.createdAt.slice(0, 19).replace("T", " ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </>
  );
}
