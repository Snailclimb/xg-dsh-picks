import type { ReactNode } from "react";
import type { Plugin } from "@/data/catalog-types";
import MarkdownBody from "./markdown-body";
import { PluginImagePreview } from "./plugin-cover";

export function PluginIntroduction({ plugin, children }: { plugin: Plugin; children?: ReactNode }) {
  return (
    <section className="panel plugin-intro" aria-labelledby="intro-title">
      <h2 id="intro-title" className="section-title">插件介绍</h2>
      <p className="plugin-intro-meta">适用场景：{plugin.tags.join(" · ")}</p>
      {plugin.introImageUrl && <PluginImagePreview src={plugin.introImageUrl} name={plugin.name} />}
      <MarkdownBody body={plugin.summary.trim()} className="plugin-overview" headingLevel="h3" />
      {children}
    </section>
  );
}
