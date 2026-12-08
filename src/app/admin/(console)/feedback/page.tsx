import Link from "next/link";
import { AdminEmpty } from "@/components/admin/chrome";
import { FeedbackQueue } from "@/components/admin/feedback-queue";
import { adminPageIdentity } from "@/server/admin/page";
import { feedbackPage } from "@/server/admin/feedback-queue";

export default async function FeedbackQueuePage({ searchParams }: PageProps<"/admin/feedback">) {
  if (!await adminPageIdentity()) return null;
  const query = await searchParams;
  const params = new URLSearchParams();
  for (const key of ["status", "cursor", "contributor"]) if (typeof query[key] === "string") params.set(key, query[key]);
  const initial = await feedbackPage(Object.fromEntries(params)).catch(() => null);
  return initial ? <FeedbackQueue initial={initial} search={params.toString()} />
    : <AdminEmpty title="无法读取反馈"><Link href="/admin/feedback">重新打开队列</Link></AdminEmpty>;
}
