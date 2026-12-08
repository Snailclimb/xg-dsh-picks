import Link from "next/link";
import { AdminPageHead } from "@/components/admin/chrome";
import { UpdateAnnouncement } from "@/components/admin/update-announcement";
import { readPublicCatalog } from "@/server/catalog/public-runtime";
import { adminPageIdentity } from "@/server/admin/page";
import { updateHistory } from "@/server/community/plugin-updates";
import { updateCursor } from "@/server/community/update-cursor";
import { database } from "@/server/community/db";
import { updateSyncState } from "@/server/community/schema";
import { desc } from "drizzle-orm";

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
      {history.rows.map(row => <article key={row.id} className="admin-mt">
        <strong>{row.title}</strong>
        <p className="admin-meta">{publicPlugin(row.pluginId)?.name} · {row.kind} · {row.publishedAt.toISOString()}</p>
      </article>)}
      {!history.rows.length && <p>暂无更新记录。</p>}
      {history.nextCursor && <Link className="admin-link" href={"/admin/updates?cursor=" + encodeURIComponent(history.nextCursor)}>下一页</Link>}
    </section>
    <section className="admin-card admin-mt"><h2 className="admin-card-title">最近同步状态</h2>
      <p className="admin-meta">{sync.length ? "最多显示 20 个同步来源。" : "尚未执行同步，请启动 community:updates:worker。"}</p>
      {sync.map(row => <p key={row.repository}>{row.repository} · {row.error ?? "正常"} · 下次从第 {row.nextPage} 页继续 · {row.nextAttemptAt.toISOString()}</p>)}
    </section>
  </>;
}
