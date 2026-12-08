import { AdminPageHead } from "@/components/admin/chrome";
import { TasksUnavailable } from "@/components/admin/repository-task";
import { TaskOverview } from "@/components/admin/task-overview";
import { adminPageIdentity } from "@/server/admin/page";
import { repositoryTaskOverview, validRunStatus } from "@/server/repository-sync/runs";

export default async function TasksPage({ searchParams }: PageProps<"/admin/tasks">) {
  const identity = await adminPageIdentity("/admin/tasks");
  if (!identity) return null;
  const query = await searchParams;
  const status = validRunStatus(typeof query.status === "string" ? query.status : undefined);
  const cursor = typeof query.cursor === "string" ? query.cursor : undefined;
  const view = await repositoryTaskOverview(identity.role, status, cursor);
  return <>
    <AdminPageHead title="任务" />
    {view.availability === "ready" ? <TaskOverview initial={view} status={status} cursor={cursor} /> :
      <TasksUnavailable availability={view.availability} />}
  </>;
}
