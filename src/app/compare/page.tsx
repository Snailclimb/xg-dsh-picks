import { directoryQuery, returnDirectoryHref } from "@/lib/plugin-links";
import Form from "next/form";
import Link from "next/link";
import { CatalogPresentation } from "@/components/catalog-presentation";
import { CopyPageLink } from "@/components/copy-page-link";
import { MobileCompareFields } from "@/components/mobile-compare-fields";
import { PluginIcon } from "@/components/plugin-icon";
import { PluginToolsShell } from "@/components/plugin-tools-shell";
import { Button } from "@/components/ui/button";
import { compareHref, compareLimit, comparisonRows } from "@/lib/plugin-compare";
import { readPublicCatalog } from "@/server/catalog/public-runtime";
import { selectPresentation } from "@/server/catalog/presentation";

export const metadata = { title: "插件对比 | DeepSeek Harness" };

function FieldValue({ label, value }: { label: string; value: string }) {
  if (value === "待确认") return <span className="tool-subtitle">{value}</span>;
  if (label === "安装命令") return <code className="comparison-command">{value}</code>;
  return <span>{value}</span>;
}

export default async function Page({ searchParams }: { searchParams: Promise<{ id?: string | string[]; diff?: string; from?: string }> }) {
  const { id, diff, from } = await searchParams;
  const directorySearch = typeof from === "string" ? directoryQuery(from) : undefined;
  const catalog = await readPublicCatalog();
  const requested = Array.isArray(id) ? id : id ? [id] : [];
  const ids = [...new Set(requested.map(catalog.canonicalPluginId))].filter(id => catalog.publicPlugin(id)).slice(0, compareLimit);
  const plugins = ids.map(id => catalog.publicPlugin(id)!);
  const differences = diff === "1";
  const rows = comparisonRows(plugins).filter(row => !differences || new Set(row.values).size > 1);

  return <PluginToolsShell directorySearch={directorySearch}>
    <header className="tools-heading"><div>
      <h1>插件对比</h1>
      {plugins.length >= 2 && <p className="tools-meta">{plugins.length} 款插件<span>·</span>{rows.length} 项{differences ? "差异" : "对比"}</p>}
    </div>
    {plugins.length >= 2 && <div className="tool-actions compare-actions">
      <Form action="/compare" scroll={false}>
        {ids.map(id => <input key={id} type="hidden" name="id" value={id} />)}
        {directorySearch !== undefined && <input type="hidden" name="from" value={directorySearch} />}
        {!differences && <input type="hidden" name="diff" value="1" />}
        <button type="submit" className="difference-switch" aria-pressed={differences}>
          <span className="switch-track" aria-hidden="true" />只看差异
        </button>
      </Form>
      <CopyPageLink key={String(differences)} path={compareHref(ids, differences)} label="复制对比链接" />
    </div>}</header>
    {plugins.length < 2 ? <div className="tool-empty"><p>请选择至少两个仍在目录中的插件。</p>
      <Button asChild><Link href={returnDirectoryHref(directorySearch ?? "")}>去选择插件</Link></Button></div> : <CatalogPresentation value={selectPresentation(catalog.presentation, plugins)}>
      <div className="comparison-desktop"><table className="compare-table">
        <caption className="sr-only">插件运行、接入和安装条件</caption>
        <thead><tr><th scope="col">对比项</th>{plugins.map(plugin => <th scope="col" key={plugin.id}>
          <PluginIcon id={plugin.id} category={plugin.category} repositoryUrl={plugin.repositoryUrl} />
          <Link href={"/plugins/" + plugin.id}>{plugin.name}</Link><small>{plugin.author}</small>
        </th>)}</tr></thead>
        <tbody>{rows.map(row => <tr key={row.label}><th scope="row">{row.label}</th>
          {row.values.map((value, i) => <td key={ids[i]}><FieldValue label={row.label} value={value} /></td>)}</tr>)}</tbody>
      </table></div>
      <MobileCompareFields
        plugins={plugins.map(({ id, name, category, repositoryUrl }) => ({ id, name, category, repositoryUrl }))}
        rows={rows}
      />
      {!rows.length && <p role="status">这些插件的已列资料相同。</p>}
    </CatalogPresentation>}
  </PluginToolsShell>;
}
