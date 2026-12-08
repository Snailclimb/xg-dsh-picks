import { notFound } from "next/navigation";
import { TasksUnavailable } from "@/components/admin/repository-task";
import { TaskRunDetail } from "@/components/admin/task-run-detail";
import { AdminError } from "@/server/admin/http";
import { adminPageIdentity } from "@/server/admin/page";
import { repositoryRunDetail } from "@/server/repository-sync/detail";
import { readRepositorySchedule } from "@/server/repository-sync/runs";

export default async function TaskRunPage({ params }: PageProps<"/admin/tasks/[runId]">) {
  const identity = await adminPageIdentity("/admin/tasks");
  if (!identity) return null;
  const view = await readRepositorySchedule();
  if (view.availability !== "ready") return <TasksUnavailable availability={view.availability} />;
  const detail = await repositoryRunDetail((await params).runId, identity).catch(error => {
    if (error instanceof AdminError && error.status === 404) notFound();
    throw error;
  });
  return <TaskRunDetail initial={detail} />;
}
