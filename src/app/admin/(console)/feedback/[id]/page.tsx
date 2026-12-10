import { safeFeedbackReturn } from "@/server/admin/nav";
import Link from "next/link";
import { AdminBadge } from "@/components/admin/primitives";
import { FeedbackStatus } from "@/components/admin/feedback-status";
import { beijingDateTime } from "@/lib/metrics";
import { kindLabels } from "@/lib/admin-feedback";
import { requestTopics } from "@/lib/feedback";
import { notFound } from "next/navigation";
import { z } from "zod";
import { AdminPageHead } from "@/components/admin/chrome";
import { FeedbackReview } from "@/components/admin/contribution-review";
import { readOptionalPublicCatalog } from "@/server/catalog/public-runtime";
import { contributionLabels } from "@/lib/contributions";
import { feedbackReviewDetail, matchingPublicSubmissions } from "@/server/admin/contributions";
import { adminPageIdentity } from "@/server/admin/page";

export default async function FeedbackDetail({ params, searchParams }: PageProps<"/admin/feedback/[id]">) {
  const identity = await adminPageIdentity();
  if (!identity) return null;
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const detail = await feedbackReviewDetail(id);
  if (!detail) notFound();
  const { feedback, contributor, contribution } = detail;
  const returnPath = safeFeedbackReturn((await searchParams).return, feedback.status, identity.role === "admin");
  const input = feedback.input;
  const catalog = input.kind !== "support" || contribution ? await readOptionalPublicCatalog() : null;
  const canonical = feedback.pluginId ? catalog?.publicPlugin(catalog.canonicalPluginId(feedback.pluginId)) : undefined;
  const matches = input.kind === "submission" ? matchingPublicSubmissions(input, catalog?.publicPlugins ?? []) : canonical ? [canonical] : [];
  const pending = feedback.status === "pending";
  const reviewable = !contribution && (pending || (input.kind !== "support" && feedback.status === "resolved"));
  const source = kindLabels[input.kind];
  return <>
    <AdminPageHead title={input.kind === "support" ? requestTopics[input.topic] : source}
      breadcrumb={<Link className="admin-link" href={returnPath}>← 返回反馈队列</Link>}
      subtitle={<>提交于 {beijingDateTime(feedback.createdAt.toISOString())}</>}
      actions={<div className="admin-inline-stats"><AdminBadge>{source}</AdminBadge>
        <FeedbackStatus status={feedback.status} accepted={Boolean(contribution)} /></div>} />
    <div className="admin-feedback-workspace">
      <div className="admin-stack">
        <section className="admin-card">
          <h2 className="admin-card-title">提交资料</h2>
          <dl className="admin-detail admin-feedback-detail admin-mt">
            {input.kind === "submission" ? <>
              <dt>仓库</dt><dd>{input.repositoryUrl}</dd>
              <dt>推荐理由</dt><dd>{input.summary || "未填写"}</dd>
              <dt>仓库内路径</dt><dd>{input.subpath || "根目录"}</dd>
              <dt>npm 包名</dt><dd>{input.npmPackage || "未填写"}</dd>
            </> : input.kind === "support" ? <>
              <dt>申请内容</dt><dd>{input.issue}</dd>
            </> : <>
              <dt>插件</dt><dd>{canonical?.name ?? feedback.pluginId}</dd>
              <dt>反馈内容</dt><dd>{input.issue}</dd>
            </>}
            {input.kind !== "support" && <><dt>用户提交的依据</dt><dd>{input.evidence || "未填写"}</dd></>}
          </dl>
        </section>
        <section className="admin-card admin-review-head">
          <h2 className="admin-card-title">提交人</h2>
          {identity.role === "admin"
            ? <Link className="admin-link" href={"/admin/users/site/" + contributor.id}>{contributor.name}</Link>
            : <span>{contributor.name}</span>}
        </section>
        {contribution && <section className="admin-card">
          <h2 className="admin-card-title">采纳记录</h2>
          <dl className="admin-detail admin-feedback-detail admin-mt">
            <dt>采纳类别</dt><dd>{contributionLabels[contribution.kind]}</dd>
            <dt>关联插件</dt><dd>{catalog?.publicPlugin(catalog.canonicalPluginId(contribution.pluginId))?.name ?? contribution.pluginId}</dd>
            <dt>采纳依据</dt><dd>{contribution.evidence}</dd>
          </dl>
        </section>}
      </div>
      <div className="admin-stack admin-feedback-decision">
        {!pending && <section className="admin-card">
          <h2 className="admin-card-title">处理记录</h2>
          <dl className="admin-detail admin-feedback-detail admin-mt">
            <dt>公开回复</dt><dd>{feedback.publicReply || "未发送"}</dd>
            {feedback.note && feedback.note !== feedback.publicReply && <><dt>内部说明</dt><dd>{feedback.note}</dd></>}
          </dl>
        </section>}
        {reviewable && <FeedbackReview key={feedback.status} id={id} source={input.kind} pending={pending}
          plugins={matches.map(({ id, name }) => ({ id, name }))} />}
      </div>
    </div>
  </>;
}
