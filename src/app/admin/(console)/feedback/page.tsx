import Link from "next/link";
import { AdminEmpty, AdminForbidden } from "@/components/admin/chrome";
import { FeedbackQueue } from "@/components/admin/feedback-queue";
import { adminPageIdentity } from "@/server/admin/page";
import { feedbackPage } from "@/server/admin/feedback-queue";

export default async function FeedbackQueuePage({ searchParams }: PageProps<"/admin/feedback">) {
  const identity = await adminPageIdentity();
  if (!identity) return null;
  const query = await searchParams;
  if (query.contributor !== undefined && identity.role !== "admin") return <AdminForbidden />;
  const initial = await feedbackPage(query, identity.role).catch(() => null);
  return initial ? <FeedbackQueue initial={initial} />
    : <AdminEmpty title="无法读取反馈"><Link href="/admin/feedback">重新打开队列</Link></AdminEmpty>;
}
