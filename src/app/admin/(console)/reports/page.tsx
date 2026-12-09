import { NicknameQueue } from "./nickname-queue";
import Link from "next/link";
import { AdminPageHead } from "@/components/admin/chrome";
import { ModerationQueue } from "@/components/admin/moderation-queue";
import { adminPageIdentity } from "@/server/admin/page";
import { moderationPage } from "@/server/admin/moderation-queue";

export default async function ReportsPage({ searchParams }: PageProps<"/admin/reports">) {
  if (!await adminPageIdentity()) return null;
  const params = await searchParams;
  const nicknames = params.tab === "nicknames";
  const mode = params.recent === "1" ? "recent" : params.tab === "reports" ? "pending" : "comments";
  return <>
    <AdminPageHead title={nicknames ? "昵称审核" : mode === "comments" ? "评论审核" : "评论举报"} subtitle={nicknames ? "核对申请昵称，通过后会同步到用户资料和历史评论。" : mode === "comments" ?
      "新评论、回复和编辑后的正文通过审核后才会公开。" : "核对原文与举报原因。处理后，举报人可在帮助与反馈页查看结果。"} />
    <p className="admin-meta"><Link className="admin-link" href="/admin/reports">评论审核</Link>{" · "}
      <Link className="admin-link" href="/admin/reports?tab=nicknames">昵称审核</Link>{" · "}
      <Link className="admin-link" href="/admin/reports?tab=reports">待处理举报</Link>{" · "}
      <Link className="admin-link" href="/admin/reports?recent=1">最近举报</Link></p>
    {nicknames ? <NicknameQueue after={params.after} /> : <ModerationQueue mode={mode} initial={await moderationPage(mode, null)} />}
  </>;
}
