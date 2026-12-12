import { connection } from "next/server";
import { notFound } from "next/navigation";
import Link from "next/link";
import ArrowRight from "kubai-icons-react/icons/arrow-right";
import List from "kubai-icons-react/icons/list";
import { CatalogPresentation } from "@/components/catalog-presentation";
import { Avatar } from "@/components/community/avatar";
import { PluginIcon } from "@/components/plugin-icon";
import { PluginToolsShell } from "@/components/plugin-tools-shell";
import { readPublicCatalog } from "@/server/catalog/public-runtime";
import { selectPresentation } from "@/server/catalog/presentation";
import { sharedList } from "@/server/community/plugin-lists";

export const metadata = { title: "插件清单 | DeepSeek Harness" };
export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const catalog = await readPublicCatalog();
  const list = await sharedList((await params).token, catalog);
  if (!list) notFound();
  const entries = list.entries.map(entry => ({ ...entry, plugin: catalog.publicPlugin(entry.pluginId)! }));
  const presentation = selectPresentation(catalog.presentation, entries.map(entry => entry.plugin));
  return <PluginToolsShell><CatalogPresentation value={presentation}><article className="collection-sheet">
    <header className="collection-cover">
      <p className="tools-meta"><List size={18} variant="color" color="var(--violet-11)" trigger="none" aria-hidden="true" />插件清单<span>·</span>{list.entries.length} 款插件</p>
      <h1>{list.title}</h1>
      {list.curator && (
        <p className="collection-curator">
          <span>整理者</span>
          <Link href={list.curator.profileHref} prefetch={false} className="collection-curator-link">
            <Avatar {...list.curator} />
            <span>{list.curator.name}</span>
          </Link>
        </p>
      )}
    </header>
    {list.entries.length === 0 && <p className="tool-empty">这份清单中的插件已下架。</p>}
    <ol className="shared-list">{entries.map(({ pluginId, note, plugin }) => {
      return <li key={pluginId}><div className="shared-identity">
        <PluginIcon id={plugin.id} category={plugin.category} repositoryUrl={plugin.repositoryUrl} />
        <div><h2><Link href={"/plugins/" + pluginId}>{plugin.name}</Link></h2><p>{plugin.author}</p></div>
        <ArrowRight size={18} trigger="none" aria-hidden="true" />
      </div>
      <div className="shared-copy"><p>{plugin.shortDescription || plugin.summary}</p>
        {note && <div className="collection-note"><strong>选用理由</strong><blockquote>{note}</blockquote></div>}</div></li>;
    })}</ol>
  </article></CatalogPresentation></PluginToolsShell>;
}
