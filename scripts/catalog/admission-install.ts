import { posix } from "node:path";
import { z } from "zod";
import { npmName, relativePath } from "../data/schema";

type Material = {
  readme: string;
  canonical: string;
  subpath: string;
  manifest: unknown;
  /** Read a file from the verified repository commit, relative to the repository root. */
  read: (path: string) => Promise<string | null>;
};
export type ExtensionInstall = { command: string; environment: string; files: string[]; document?: { path: string; text: string } };

const bundleManifest = z.object({ name: z.string(), dsh: z.object({ bundle: z.object({ patch: z.string() }) }) });
const localBundleCommand = /^(dsh|npx @deepseek-ai\/dsh@[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?) plugin (?:--profile [\w-]+ )?add (?:-w )?(link:\.\/|\.\/|\/path\/to\/)([\w./-]+)$/;
const shellPath = /^[\w.-]+(?:\/[\w.-]+)*$/;

async function bundleFiles(directory: string, patchPath: string, read: Material["read"]) {
  const patch = patchPath.replace(/^\.\//, "");
  if (!patch || !relativePath.safeParse(patch).success) throw new Error("作者声明的 DSH 补丁路径无效");
  const file = directory + "/" + patch;
  const contents = await read(file);
  if (!contents || !/^\s*-\s+(?:insert|replace|override|modify|remove):/m.test(contents))
    throw new Error("安装目录缺少清单声明的有效 DSH 补丁文件：" + file);
  return [directory + "/package.json", file];
}

// Collect only main-script evidence up to the installation. Decline ambiguous
// shell constructs instead of interpreting them or running the author's script.
function installerPrefix(lines: string[], install: string): string[] | null {
  const prefix: string[] = [];
  let inFunction = false;
  for (const line of lines) {
    if (!line || line.startsWith("#")) continue;
    // A heredoc can contain arbitrary commands and braces. Bash <<< is a here-string.
    if (/(?:^|[^<])<<(?!<)/.test(line)) return null;
    if (/^(?:function\s+)?[\w-]+\s*\(\s*\)\s*\{$/.test(line)) {
      if (inFunction) return null;
      inFunction = true;
      continue;
    }
    if (line === install) return inFunction ? null : prefix;
    if (inFunction) {
      if (line === "}") inFunction = false;
      continue;
    }
    // A parenthesized (cd ... && ...) runs in its own directory.
    if (/(?:^|[;&|]\s*)(?:(?:builtin|command)\s+)?(?:exit|return|exec|cd|pushd|popd)(?=$|[\s;&|])/.test(line)) return null;
    prefix.push(line);
  }
  return null;
}

// Only inspect the pinned checkout. Never execute the installer or expand shell expressions.
async function sourceInstaller({ readme, subpath, read }: Material): Promise<ExtensionInstall | null> {
  if (subpath || !/\bDSH\b|DeepSeek Harness/i.test(readme)) return null;
  const command = readme.split(/\r?\n/).map(line => line.trim().replace(/^\$ /, ""))
    .find(line => /^\.\/(?:scripts\/)?install\.sh$/.test(line));
  if (!command) return null;
  const path = command.slice(2);
  const script = await read(path);
  if (!script) return null;
  const lines = script.split(/\r?\n/).map(line => line.trim());
  const installs = lines.filter(line => !line.startsWith("#") && /\bdsh plugin (?:--profile [\w-]+ )?add /.test(line));
  if (installs.length !== 1) return null;
  const prefix = installerPrefix(lines, installs[0]);
  if (!prefix) return null;
  const line = installs[0].replace(/^\(cd "\$ROOT" && (.+)\)$/, "$1");
  const invocation = line.replace(/^pnpm exec /, "").replace(/ >\/dev\/null$/, "");
  const local = localBundleCommand.exec(invocation);
  const link = /^dsh plugin (?:--profile [\w-]+ )?add (?:-w )?"([^"]+)@link:\$([A-Z_][A-Z_0-9]*)"$/.exec(invocation);
  let directory: string | undefined;
  if (local && local[2] !== "/path/to/") {
    directory = local[3];
  } else if (link && npmName.safeParse(link[1]).success) {
    const variable = link[2] + "=";
    const assignments = prefix.filter(entry => entry.startsWith(variable));
    if (assignments.length !== 1) return null;
    directory = /^"\$ROOT\/(.+)"$/.exec(assignments[0].slice(variable.length))?.[1];
  }
  if (!directory || !shellPath.test(directory) || !relativePath.safeParse(directory).success) return null;
  const manifest = bundleManifest.safeParse(JSON.parse(await read(directory + "/package.json") ?? "null"));
  if (!manifest.success || (link && manifest.data.name !== link[1])) throw new Error("源码安装目标与 DSH 插件清单不符");
  return { command, environment: "检出作者仓库，核对脚本后在仓库根目录运行。支持的平台和安装后配置见作者文档。",
    files: [path, ...await bundleFiles(directory, manifest.data.dsh.bundle.patch, read)] };
}

async function localBundle({ readme, manifest, subpath, read }: Material): Promise<ExtensionInstall | null> {
  const parsed = bundleManifest.safeParse(manifest);
  if (!parsed.success || !subpath || !shellPath.test(subpath) || !relativePath.safeParse(subpath).success) return null;
  for (const line of readme.split(/\r?\n/)) {
    const command = line.trim().replace(/^\$ /, "");
    const match = localBundleCommand.exec(command);
    if (!match) continue;
    const placeholder = match[2] === "/path/to/";
    if (match[3] !== (placeholder ? posix.basename(subpath) : subpath)) continue;
    return { command: placeholder ? command.replace(match[2] + match[3], "./" + subpath) : command,
      environment: "检出作者仓库后，在仓库根目录运行。安装目标为 " + subpath + "。",
      files: await bundleFiles(subpath, parsed.data.dsh.bundle.patch, read) };
  }
  return null;
}

function skillName(text: string | null) {
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text ?? "")?.[1];
  return header && /^name:\s*["']?([a-z\d-]+)["']?\s*$/m.exec(header)?.[1];
}

async function repoSkills({ readme, canonical, subpath, read }: Material): Promise<ExtensionInstall | null> {
  if (subpath) return null;
  // Bind the command to the paragraph about DSH; similarly shaped instructions for other hosts are common.
  const hostParagraphs = readme.split(/\r?\n\s*\r?\n/).filter(p => /DeepSeek Harness|\bDSH\b/i.test(p));
  for (const paragraph of hostParagraphs) {
    const install = /`(npx skills add ([\w.-]+\/[\w.-]+) -a ([\w-]+))`/.exec(paragraph);
    if (!install || install[2].toLowerCase() !== canonical.toLowerCase() || !/\.agents\/skills/.test(paragraph)) continue;
    const repositoryName = canonical.split("/")[1].toLowerCase();
    const candidates = new Set([repositoryName, ...Array.from(readme.matchAll(/^\|\s*`([a-z\d-]+)`\s*\|/gm), m => m[1])]);
    for (const name of [...candidates].slice(0, 12)) {
      if (!/^[a-z\d-]+$/.test(name)) continue;
      const file = "skills/" + name + "/SKILL.md";
      if (skillName(await read(file)) === name) return { command: install[1],
        environment: "在项目目录运行，DeepSeek Harness 会从 .agents/skills 加载安装的 Skill。", files: [file] };
    }
    throw new Error("作者声明支持 DSH，但未找到对应的 Agent Skill 文件");
  }
  return null;
}

// Restrict TOML evidence to simple, literal assignments in the corresponding table.
function table(toml: string, name: string) {
  const heading = "[" + name + "]";
  const lines = toml.split(/\r?\n/);
  const start = lines.findIndex(line => line.trim() === heading);
  if (start === -1) return "";
  const end = lines.findIndex((line, i) => i > start && /^\s*\[[\w"']/.test(line));
  return lines.slice(start + 1, end === -1 ? undefined : end).join("\n");
}

async function pythonSkill({ readme, subpath, read }: Material): Promise<ExtensionInstall | null> {
  if (subpath || !/\bDSH\b|DeepSeek Harness/i.test(readme)) return null;
  const install = /^([a-z][\w-]*) skill install\s*(?:#.*)?$/m.exec(readme);
  if (!install) return null;
  const [pyproject, project] = await Promise.all([read("pyproject.toml"), read("skillproj.toml")]);
  if (!pyproject || !project) throw new Error("缺少 Python 工具或 DSH Skill 目标清单");
  const pkg = /^name\s*=\s*["']([a-z][\w.-]*)["']\s*$/m.exec(table(pyproject, "project"))?.[1];
  const cli = install[1];
  const scripts = table(pyproject, "project.scripts");
  const entry = new RegExp("^" + cli + '\\s*=\\s*["\']([a-zA-Z_][\\w.]*)[:][\\w]+["\']\\s*$', "m").exec(scripts);
  const pip = Array.from(readme.matchAll(/^(pip install ["']?([\w.-]+)(?:\[[\w,-]+\])?["']?)[ \t]*(?:#.*)?$/gm)).find(m => m[2] === pkg);
  const source = /^source\s*=\s*["']([\w./-]+)["']\s*$/m.exec(table(project, "skill"))?.[1];
  const output = /^dsh\s*=\s*["']([\w./-]+)["']\s*$/m.exec(table(project, "build.output"))?.[1];
  if (!entry || !pip || !source || !relativePath.safeParse(source).success || !output || !relativePath.safeParse(output).success ||
      !/^targets\s*=\s*\[[^\]]*["']dsh["'][^\]]*\]/m.test(table(project, "build")))
    throw new Error("Python 工具的安装命令、CLI 入口或 DSH 构建目标无法对应");
  const skill = source + "/SKILL.md";
  const cliFile = "src/" + entry[1].replaceAll(".", "/") + ".py";
  const skillCli = posix.join(posix.dirname(cliFile), "skill", "cli.py");
  const [document, main, args] = await Promise.all([read(skill), read(cliFile), read(skillCli)]);
  if (!skillName(document) || !main || !/^\s*from \.skill import cli(?: as \w+)?\s*$/m.test(main) ||
      !args || !/add_parser\(\s*["']install["']/.test(args) ||
      !/install\.add_argument\(\s*["']--target["']/.test(args))
    throw new Error("无法从作者 Skill 文件和 CLI 实现核实 DSH 安装参数");
  return { command: pip[1] + "\n" + cli + " skill install --target dsh",
    environment: "在支持该 SDK 的 Python 环境中依次运行，第二行会为 DeepSeek Harness 安装 Skill。",
    files: ["pyproject.toml", "skillproj.toml", skill, cliFile, skillCli] };
}

export async function resolveExtensionInstall(material: Material): Promise<ExtensionInstall | null> {
  return await localBundle(material) ?? await repoSkills(material) ?? await pythonSkill(material) ?? await sourceInstaller(material);
}

/** A provider CLI deploys workspace skills and is distributed separately from native DSH bundles. */
export async function providerCliInstall(material: Material, published: unknown): Promise<ExtensionInstall | null> {
  const cli = z.object({ name: z.string(), bin: z.record(z.string(), z.string()) });
  const local = cli.safeParse(material.manifest), registry = cli.safeParse(published);
  if (!local.success || !registry.success || material.subpath || local.data.name !== registry.data.name) return null;
  const name = local.data.name;
  if (!/^[a-z][a-z0-9-]*$/.test(name)) return null;
  const entry = local.data.bin[name];
  if (!entry || entry !== registry.data.bin[name] || !relativePath.safeParse(entry).success) return null;
  const setup = material.readme.split(/\r?\n/).find(line =>
    line === "npm i -g " + name || line === "npm install -g " + name);
  const command = name + " use all --provider deepseek-harness";
  const path = "docs/providers/deepseek-harness.md";
  if (!setup || !material.readme.includes("(" + path + ")")) return null;
  const guide = await material.read(path);
  if (!guide?.split(/\r?\n/).includes(command) || !guide.includes(".agents/skills/") || !await material.read(entry)) return null;
  return { command: setup + "\n" + command, environment: "在目标项目目录运行。第一行安装作者 CLI，第二行为当前工作区部署 DeepSeek Harness 适配。",
    files: [entry, path], document: { path, text: guide } };
}

// Fallback for a verified registry mapping. Keep the action and its argument
// adjacent so a package mentioned elsewhere cannot become installation evidence.
export function documentedNpmInstall(text: string, pkg: { name: string; version?: string } | null): ExtensionInstall | null {
  if (!pkg) return null;
  const matches = (target: string) => target === pkg.name ||
    (!!pkg.version && /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(pkg.version) && target === pkg.name + "@" + pkg.version);
  const lines = text.split(/\r?\n/).map(line => line.trim());
  let profile: ExtensionInstall | null = null;
  for (const [index, line] of lines.entries()) {
    const command = line.replace(/^\$ /, "").replace(/^`([^`]+)`$/, "$1");
    const cli = /^dsh plugin --profile (<(?:你的)?(?:profile|名字|配置名|配置名称|配置文件名|name)>) add (\S+)$/i.exec(command);
    if (!profile && cli && matches(cli[2])) {
      profile = { command, environment: "运行前将 " + cli[1] + " 替换为实际的 DSH profile 名称，不要保留尖括号。", files: [] };
    }

    const panel = line.replace(/\*\*/g, "");
    if (/不要|切勿|禁止|无需|请勿|不建议|不支持/.test(panel)) continue;
    const search = /插件页搜(?:索)?\s*`([^`]+)`\s*(?:并)?安装/.exec(panel);
    const input = /(?:插件\s*→\s*添加插件[」】]?|官方插件安装界面中?)\s*[，,]?\s*(?:选择 npm [^，。；`]{1,32}，)?(?:输入|填写(?:并安装)?)\s*[:：]?\s*(.*)$/.exec(panel);
    if (!search && !input) continue;
    let target = search?.[1] ?? /^`([^`]+)`/.exec(input?.[1] ?? "")?.[1];
    if (!target && input?.[1] === "") {
      const fence = index + (lines[index + 1] === "" ? 2 : 1);
      if (/^```(?:text|plaintext)?$/.test(lines[fence]) && lines[fence + 2] === "```")
        target = lines[fence + 1];
    }
    if (target && matches(target)) {
      const action = search ? "在 DSH 插件页搜索下方包名并安装" : "在 DSH 的「添加插件」面板输入下方内容并安装";
      return { command: target, environment: action + "，无需在终端执行。", files: [] };
    }
  }
  return profile;
}
