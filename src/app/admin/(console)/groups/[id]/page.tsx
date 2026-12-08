import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminEmpty, AdminPageHead } from "@/components/admin/chrome";
import { GroupEditor } from "@/components/admin/group-editor";
import { adminPageIdentity } from "@/server/admin/page";
import { catalogMode } from "@/server/catalog/config";
import { selectedBaselineOptions } from "@/server/catalog/baseline-options";
import { getGroup } from "@/server/catalog/store";
import { safeAdminListPath } from "@/server/admin/nav";

export const dynamic = "force-dynamic";

export default async function GroupDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ return?: string | string[] }>;
}) {
  const identity = await adminPageIdentity();
  if (!identity) return null;
  if (catalogMode() !== "db") return <AdminEmpty title="需要数据库编辑模式">启用 CATALOG_EDIT_MODE=db 后可编辑分组。</AdminEmpty>;
  const { id } = await params;
  const query = await searchParams;
  const returnPath = safeAdminListPath(typeof query.return === "string" ? query.return : null, "/admin/groups");
  const group = await getGroup(id);
  if (!group.baseline && !group.active) notFound();
  const fields = (group.active?.fields ?? group.baseline ?? {}) as {
    name?: string; kind?: string; parentPluginId?: string; memberIds?: string[]; standaloneIds?: string[]; sources?: string[]; reason?: string;
    deleted?: boolean;
  };
  const plugins = await selectedBaselineOptions([fields.parentPluginId ?? "", ...(fields.memberIds ?? []), ...(fields.standaloneIds ?? [])]);
  return (
    <>
      <AdminPageHead
        title={fields.name ?? id}
        subtitle={id}
        actions={<Link className="admin-link" href={returnPath}>返回分组</Link>}
      />
      {fields.deleted === true ? <div className="admin-note admin-mb">该分组已标记为随发布移除。</div> : null}
      <GroupEditor
        isNew={false}
        groupId={id}
        version={group.active?.version ?? 0}
        initialFields={fields}
        plugins={plugins}
      />
      <section className="admin-card admin-mt">
        <h2 className="admin-card-title">版本历史</h2>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead><tr><th>版本</th><th>状态</th><th>时间</th></tr></thead>
            <tbody>{group.history.map((row) => <tr key={row.id}><td>v{row.version}</td><td>{row.state}</td><td>{row.createdAt.slice(0, 19).replace("T", " ")}</td></tr>)}</tbody>
          </table>
        </div>
      </section>
    </>
  );
}
