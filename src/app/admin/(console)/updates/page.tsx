import Link from "next/link";
import { AdminBadge } from "@/components/admin/primitives";
import { beijingDateTime } from "@/lib/metrics";
import { AdminEmpty, AdminPageHead } from "@/components/admin/chrome";
import { UpdateAnnouncement } from "@/components/admin/update-announcement";
import { readPublicCatalog } from "@/server/catalog/public-runtime";
import { adminPageIdentity } from "@/server/admin/page";
import { updateHistory } from "@/server/community/plugin-updates";
import { updateCursor } from "@/server/community/update-cursor";
import { database } from "@/server/community/db";
import { updateSyncState } from "@/server/community/schema";
import { desc } from "drizzle-orm";

const labels = { version: "新版本", github_release: "仓库发布", announcement: "公告" };

export default async function UpdatesPage({ searchParams }: { searchParams: Promise<{ cursor?: string }> }) {
  if (!await adminPageIdentity()) return null;
  const query = await searchParams;
  const catalog = await readPublicCatalog();
  const { publicPlugins, publicPlugin } = catalog;
  const history = await updateHistory(undefined, updateCursor(query.cursor), catalog);
  const sync = await database().select().from(updateSyncState).orderBy(desc(updateSyncState.nextAttemptAt)).limit(20);
  return <>
    <AdminPageHead title="插件更新" subtitle="发布重大公告，查看已归档的版本更新与同步状态。" />
    <UpdateAnnouncement plugins={publicPlugins.map(({ id, name }) => ({ id, name }))} />
    <section className="admin-card admin-mt"><h2 className="admin-card-title">历史更新</h2>
      {history.rows.length ? <ol className="admin-timeline">
        {history.rows.map(row => <li key={row.id}>
          <div className="admin-review-head">
            <AdminBadge tone={row.kind === "announcement" ? "warning" : "info"}>{labels[row.kind]}</AdminBadge>
            <span>{publicPlugin(row.pluginId)?.name ?? row.pluginId}</span>
            <time className="admin-meta">{beijingDateTime(row.publishedAt)}</time>
          </div>
          <strong>{row.title}</strong>
        </li>)}
      </ol> : <AdminEmpty title="暂无更新记录">归档后会在这里显示版本和公告。</AdminEmpty>}
      {history.nextCursor && <Link className="admin-link" href={"/admin/updates?cursor=" + encodeURIComponent(history.nextCursor)}>下一页</Link>}
    </section>
    <section className="admin-card admin-mt">
      <h2 className="admin-card-title">最近同步状态</h2>
      {sync.length ? <div className="admin-table-wrap">
        <table className="admin-table">
          <thead><tr><th>仓库</th><th>状态</th><th>续传页码</th><th>下次尝试（北京时间）</th></tr></thead>
          <tbody>{sync.map(row => <tr key={row.repository}>
            <td>{row.repository}</td>
            <td><AdminBadge dot tone={row.error ? "danger" : "success"}>{row.error ? "异常" : "正常"}</AdminBadge>
              {row.error && <div className="admin-meta">{row.error}</div>}</td>
            <td>{row.nextPage}</td><td>{beijingDateTime(row.nextAttemptAt)}</td>
          </tr>)}</tbody>
        </table>
      </div> : <AdminEmpty title="尚未执行同步">同步任务运行后，这里会显示最近 20 个来源。</AdminEmpty>}
    </section>
  </>;
}
