import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminForbidden, AdminPageHead } from "@/components/admin/chrome";
import { SeniorContributionReview } from "@/components/admin/contribution-review";
import { SiteUserId } from "@/components/admin/site-user-id";
import { SiteUserActions } from "@/components/admin/users";
import { ContributionBadge } from "@/components/community/contribution-badge";
import { seniorConfirmation } from "@/server/admin/contributions";
import { safeAdminListPath } from "@/server/admin/nav";
import { adminPageIdentity } from "@/server/admin/page";
import { siteUserDetail } from "@/server/admin/site-users";
import { getContributionSummary } from "@/server/community/contributions";

export const dynamic = "force-dynamic";

function time(value: Date | null) {
  return value ? value.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "—";
}

export default async function SiteUserPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ return?: string | string[] }>;
}) {
  const identity = await adminPageIdentity();
  if (!identity) return null;
  if (identity.role !== "admin") return <AdminForbidden />;

  const { id } = await params;
  const detail = /^[0-9a-f-]{36}$/i.test(id) ? await siteUserDetail(id).catch(() => null) : null;
  if (!detail) notFound();
  const [contribution, confirmation] = await Promise.all([getContributionSummary(id), seniorConfirmation(id)]);
  const query = await searchParams;
  const returnPath = safeAdminListPath(
    typeof query.return === "string" ? query.return : null,
    "/admin/users?tab=site",
  );
  const login = [detail.loginMethods.github ? "GitHub" : "", detail.loginMethods.wechat ? "公众号" : ""]
    .filter(Boolean).join("、") || "无登录方式";

  return (
    <>
      <p className="admin-meta"><Link className="admin-link" href={returnPath}>返回用户列表</Link></p>
      <AdminPageHead title={detail.name} subtitle="站点用户" />
      <div className="admin-grid-2 admin-mt">
        <div className="admin-card">
          <h2 className="admin-card-title">账号信息</h2>
          <dl className="admin-detail admin-site-user-facts admin-mt">
            <dt>站内 ID</dt><dd><SiteUserId id={detail.id} /></dd>
            <dt>状态</dt><dd className={detail.status === "active" ? "admin-ok" : "admin-bad"}>{detail.status === "active" ? "正常" : "已停用"}</dd>
            <dt>注册时间</dt><dd>{time(detail.createdAt)}</dd>
            <dt>停用时间</dt><dd>{time(detail.suspendedAt)}</dd>
            <dt>登录方式</dt><dd>{login}</dd>
          </dl>
        </div>
        <div className="admin-card">
          <h2 className="admin-card-title">内容计数</h2>
          <div className="admin-inline-stats admin-mt">
            <span>收藏 <strong className="admin-kpi">{detail.counts.favorites}</strong></span>
            <span>评分 <strong className="admin-kpi">{detail.counts.ratings}</strong></span>
            <span>评论 <strong className="admin-kpi">{detail.counts.comments}</strong></span>
          </div>
        </div>
      </div>
      <section className="admin-card admin-mt" aria-labelledby="site-user-contribution">
        <h2 className="admin-card-title" id="site-user-contribution">社区贡献</h2>
        <div className="admin-inline-stats admin-mt">
          <ContributionBadge level={contribution.level} />
          <Link className="admin-link" href={"/admin/feedback?contributor=" + id}>查看 {contribution.total} 条采纳记录</Link>
        </div>
        {confirmation && <p className="admin-meta admin-mt">确认依据：{confirmation.reason}</p>}
        <SeniorContributionReview id={id} key={String(Boolean(confirmation))} confirmed={Boolean(confirmation)}
          canConfirm={detail.status === "active" && contribution.total > 0} />
      </section>
      <div className="admin-mt">
        <SiteUserActions id={detail.id} status={detail.status} name={detail.name} />
      </div>
      <p className="admin-meta admin-mt">不显示邮箱、外部身份、令牌或会话内容。</p>
    </>
  );
}
