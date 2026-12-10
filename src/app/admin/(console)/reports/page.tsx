import { Suspense } from "react";
import { AdminPageHead } from "@/components/admin/chrome";
import { AdminSubNav } from "@/components/admin/primitives";
import { ModerationQueue } from "@/components/admin/moderation-queue";
import { reportView, reportViews } from "@/lib/admin-reports";
import { adminPageIdentity } from "@/server/admin/page";
import { moderationPage } from "@/server/admin/moderation-queue";
import { governanceCounts } from "@/server/admin/governance";
import { NicknameQueue } from "./nickname-queue";

type View = keyof typeof reportViews;
type Counts = Awaited<ReturnType<typeof governanceCounts>>;

function ReviewNav({ mode, counts }: { mode: View; counts?: Counts }) {
  return <AdminSubNav label="审核队列" items={Object.entries(reportViews).map(([key, view]) => ({
    ...view, current: key === mode,
    count: key === "comments" || key === "pending" || key === "nicknames" ? counts?.[key] : undefined,
  }))} />;
}

async function CountedReviewNav({ mode }: { mode: View }) {
  return <ReviewNav mode={mode} counts={await governanceCounts()} />;
}

export default async function ReportsPage({ searchParams }: PageProps<"/admin/reports">) {
  const identity = await adminPageIdentity();
  if (!identity) return null;
  const params = await searchParams;
  const mode = reportView(params.tab, params.recent);
  return <>
    <AdminPageHead title="社区审核" subtitle={reportViews[mode].subtitle} />
    <Suspense fallback={<ReviewNav mode={mode} />}>
      <CountedReviewNav mode={mode} />
    </Suspense>
    {mode === "nicknames" ? <NicknameQueue after={params.after} isAdmin={identity.role === "admin"} />
      : <ModerationQueue mode={mode} initial={await moderationPage(mode, null, identity.role)} />}
  </>;
}
