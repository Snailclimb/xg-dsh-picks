import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  generatedIconManifest,
  pluginIconKeys,
  resolveIconFor,
  type IconManifest,
} from "../../src/data/plugin-icons";
import { projectRoot } from "./storage";

const maxBytes = 24 * 1024;
const logoPath = /^\/plugin-icons\/[a-z0-9-]+\.[a-f0-9]{8}\.(?:webp|png)$/;
const known = new Set<string>(pluginIconKeys);

type IconInput = { id: string; category: string };
type FileProbe = { exists(path: string): boolean; size(path: string): number };

const diskProbe = (root: string): FileProbe => ({
  exists: (path) => existsSync(join(root, "public", path.replace(/^\//, ""))),
  size: (path) => statSync(join(root, "public", path.replace(/^\//, ""))).size,
});

/**
 * Shared icon validation for the file pipeline and frozen releases. Release
 * assets live in PostgreSQL, so callers supply the file probe.
 */
export function checkIconManifest(plugins: IconInput[], manifest: IconManifest, probe: FileProbe | null) {
  const published = new Set(plugins.map(({ id }) => id));
  if (published.size !== plugins.length) throw new Error("重复的公开插件 ID");
  for (const id of Object.keys(manifest.iconByPlugin)) {
    if (!published.has(id)) throw new Error("图标清单包含未发布或已删除的插件：" + id);
  }
  for (const [id, logo] of Object.entries(manifest.authorLogos)) {
    if (!published.has(id)) throw new Error("作者 Logo 绑定到未发布插件：" + id);
    if (!logoPath.test(logo.path)) throw new Error("Logo 路径或内容版本文件名不合规：" + id);
    if (!/^https:\/\//.test(logo.sourceUrl)) throw new Error("Logo 来源必须使用 https：" + id);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(logo.checkedAt) || !logo.sourceLabel.trim() || !logo.basis.trim()) {
      throw new Error("Logo 缺少来源说明或核对日期：" + id);
    }
    if (probe) {
      if (!probe.exists(logo.path)) throw new Error("Logo 文件不存在：" + logo.path);
      if (probe.size(logo.path) > maxBytes) throw new Error("Logo 超过 24 KB：" + logo.path);
    }
  }
  for (const plugin of plugins) {
    const resolved = resolveIconFor(plugin, manifest);
    if (resolved.kind === "logo") continue;
    if (!known.has(resolved.key)) throw new Error("未知的代表性图标：" + plugin.id + " / " + resolved.key);
    if (!manifest.iconByPlugin[plugin.id]) throw new Error("插件缺少显式图标映射：" + plugin.id);
  }
}

export function checkPluginIcons(plugins: IconInput[], root = projectRoot, manifest = generatedIconManifest) {
  checkIconManifest(plugins, manifest, diskProbe(root));
}
