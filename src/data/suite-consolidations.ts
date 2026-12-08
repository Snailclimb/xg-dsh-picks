import type { Plugin } from "./catalog-types";

/** Editorial consolidation, explicitly approved for this unified installer.
 * Do not infer consolidation merely because plugins share a repository.
 * Published component records remain intact for release/audit and community history.
 */
export const workbenchSuite = {
  id: "federicobuilds-dsh-workbench",
  repositoryUrl: "https://github.com/federicobuilds/dsh-workbench",
  name: "DSH Workbench",
};

export function consolidateSuites(published: readonly Plugin[]) {
  const members = published.filter(plugin => plugin.repositoryUrl.toLowerCase() === workbenchSuite.repositoryUrl && plugin.subpath?.startsWith("packages/dsh-"));
  if (!members.length) {
    return { plugins: [...published], members: [] as Plugin[] };
  }
  const existing = published.find(plugin => plugin.id === workbenchSuite.id);
  const suite: Plugin = existing ?? {
    id: workbenchSuite.id,
    name: workbenchSuite.name,
    author: "federicobuilds",
    repositoryUrl: workbenchSuite.repositoryUrl,
    summary: "为 DeepSeek Harness 提供会话管理、工作区检索、共享记忆、代理协作与截图标注等能力的插件套件。",
    category: "interface",
    tags: ["工作台套件", "统一 profile 安装"],
    aliases: [...new Set(["Workbench", ...members.flatMap(p => [p.name, ...p.aliases, ...p.tags])])],
    platforms: "DeepSeek Harness 0.2.2-rc.1；Linux、macOS。macOS 原生引导功能需上游 DSH CUA bundle。",
    cost: "套件源码开源；模型 API、外部服务及本地模型运行成本取决于所选配置。",
    requirements: "准备兼容的 DSH profile、Node.js 24.9 或更高版本、npm 和 tar。先关闭 DSH，并在可丢弃的测试 profile 中试装；命令须在 Workbench 源码目录运行。",
    limitations: "统一安装器在 Linux 安装 26 项、macOS 安装 28 项。已有 cordis.patch.yml 需要按作者说明核对 Governance 和 Judge 配置；部分能力另需 Python、Ollama 或独立 MCP 服务。",
    install: { command: "node scripts/install-profile.mjs /absolute/path/to/dsh-profile", environment: "Workbench 源码目录；将路径替换为你的测试 profile 绝对路径" },
    infoSource: "作者 README 与统一 profile 安装说明",
    sourceDocUrl: "https://github.com/federicobuilds/dsh-workbench#install",
    verification: "已收录",
    sourceCheckedAt: "2026-11-16",
    metrics: { github: members[0].metrics.github, npm: { state: "none", name: null, version: null, downloads: null } },
  };
  const ids = new Set(members.map(p => p.id));
  let inserted = false;
  const plugins = published.flatMap(plugin => {
    if (plugin.id === workbenchSuite.id) return [];
    if (!ids.has(plugin.id)) return [plugin];
    if (inserted) return [];
    inserted = true;
    return [suite];
  });
  return { plugins, members };
}
