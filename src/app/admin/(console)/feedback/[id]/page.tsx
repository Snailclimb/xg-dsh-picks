import { safeFeedbackReturn } from "@/server/admin/nav";
import Link from "next/link";
import { feedbackStatuses, requestTopics } from "@/lib/feedback";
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
  const returnPath = safeFeedbackReturn((await searchParams).return, feedback.status);
  const input = feedback.input;
  const catalog = input.kind !== "support" || contribution ? await readOptionalPublicCatalog() : null;
  const canonical = feedback.pluginId ? catalog?.publicPlugin(catalog.canonicalPluginId(feedback.pluginId)) : undefined;
  const matches = input.kind === "submission" ? matchingPublicSubmissions(input, catalog?.publicPlugins ?? []) : canonical ? [canonical] : [];
  return <>
    <p className="admin-meta"><Link className="admin-link" href={returnPath}>返回反馈队列</Link></p>
    <AdminPageHead title={input.kind === "submission" ? "插件投稿" : input.kind === "support" ? requestTopics[input.topic] : "插件反馈"} subtitle={id} />
    <section className="admin-card admin-mt">
      <dl className="admin-detail admin-feedback-detail">
        <dt>状态</dt><dd>{feedbackStatuses[feedback.status]}</dd>
        <dt>提交人</dt><dd>{identity.role === "admin"
          ? <Link className="admin-link" href={"/admin/users/site/" + contributor.id}>{contributor.name}</Link> : contributor.name}</dd>
        {input.kind === "submission" ? <>
          <dt>仓库</dt><dd>{input.repositoryUrl}</dd>
          <dt>推荐理由</dt><dd>{input.summary || "未填写"}</dd>
          <dt>仓库内路径</dt><dd>{input.subpath || "根目录"}</dd>
          <dt>npm 包名</dt><dd>{input.npmPackage || "未填写"}</dd>
        </> : input.kind === "support" ? <><dt>申请内容</dt><dd>{input.issue}</dd></> : <><dt>插件</dt><dd>{canonical?.name ?? feedback.pluginId}</dd><dt>反馈内容</dt><dd>{input.issue}</dd></>}
        {input.kind !== "support" && <><dt>用户提交的依据</dt><dd>{input.evidence || "未填写"}</dd></>}
        {feedback.note && feedback.note !== contribution?.evidence && <><dt>处理说明</dt><dd>{feedback.note}</dd></>}
        {contribution && <>
          <dt>采纳类别</dt><dd>{contributionLabels[contribution.kind]}</dd>
          <dt>关联插件</dt><dd>{catalog?.publicPlugin(catalog.canonicalPluginId(contribution.pluginId))?.name ?? contribution.pluginId}</dd>
          <dt>采纳依据</dt><dd>{contribution.evidence}</dd>
        </>}
      </dl>
    </section>
    {!contribution && (feedback.status === "pending" || (input.kind !== "support" && feedback.status === "resolved")) && <FeedbackReview id={id} source={input.kind} pending={feedback.status === "pending"}
      plugins={matches.map(({ id, name }) => ({ id, name }))} />}
  </>;
}
