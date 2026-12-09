import Link from "next/link";
import { and, asc, eq, gt, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { AdminEmpty } from "@/components/admin/chrome";
import { PendingReviewActions } from "@/components/admin/contribution-review";
import { adminDatabase } from "@/server/admin/db";
import { user } from "@/server/community/auth-schema";
import { matchesNicknameTerms } from "@/server/community/nickname-policy";
import { defaultWechatProfile } from "@/server/community/wechat-profile";

export async function NicknameQueue({ after }: { after?: string | string[] }) {
  const cursor = z.uuid().safeParse(after);
  const size = 24;
  const rows = await adminDatabase().select({
    id: user.id, approved: user.approvedNickname, candidate: user.requestedNickname, request: user.nicknameRequestId,
  }).from(user).where(and(eq(user.status, "active"), isNotNull(user.nicknameRequestId), cursor.success ? gt(user.id, cursor.data) : undefined))
    .orderBy(asc(user.id)).limit(size + 1);
  return <>
    {!rows.length && <AdminEmpty title="暂无待审核昵称">当前列表为空。</AdminEmpty>}
    {rows.slice(0, size).map(row => <section key={row.request} className="admin-card admin-mt">
      <p className="admin-meta">当前昵称 · {row.approved ?? defaultWechatProfile(row.id).name}</p>
      <h2 className="admin-card-title">申请昵称 · {row.candidate}</h2>
      {matchesNicknameTerms(row.candidate!) && <p className="admin-meta">命中昵称词库，请核对。</p>}
      <PendingReviewActions id={row.request!} />
    </section>)}
    {rows.length > size && <Link className="admin-link" href={"/admin/reports?tab=nicknames&after=" + rows[size - 1].id}>下一页</Link>}
  </>;
}
