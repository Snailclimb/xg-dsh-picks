import assert from "node:assert/strict";
import test from "node:test";
import { documentedNpmInstall, providerCliInstall, resolveExtensionInstall } from "./admission-install";

const material = (readme: string, files: Record<string, string>, subpath = "") => ({
  readme, subpath, canonical: "author/tools", manifest: null as unknown,
  read: async (path: string) => files[path] ?? null,
});

test("local DSH commands must install the exact unit and its manifest patch must exist", async () => {
  const subpath = "packages/panel";
  const source = material("dsh plugin --profile web add -w /path/to/panel", {
    "packages/panel/plugin.yml": "- insert:\n  - name: panel",
  }, subpath);
  source.manifest = { name: "panel", dsh: { bundle: { patch: "./plugin.yml" } } };
  assert.equal((await resolveExtensionInstall(source))?.command, "dsh plugin --profile web add -w ./packages/panel");
  const linked = "npx @deepseek-ai/dsh@1.0.0 plugin --profile web add link:./packages/panel";
  assert.equal((await resolveExtensionInstall({ ...source, readme: linked }))?.command, linked);
  for (const readme of [linked.replace("packages/panel", "examples/panel"), linked + " && echo hi",
    linked.replace("@deepseek-ai/dsh", "unrelated-cli")])
    assert.equal(await resolveExtensionInstall({ ...source, readme }), null);
  await assert.rejects(resolveExtensionInstall({ ...source, read: async () => null }), /补丁/);
});

test("repository skills require host-specific instructions and an authored SKILL.md", async () => {
  const source = material("**DeepSeek Harness.** Use `npx skills add author/tools -a codex` to install in .agents/skills.", {
    "skills/tools/SKILL.md": "---\nname: tools\ndescription: Tools for the host\n---\n# Tools",
  });
  const install = await resolveExtensionInstall(source);
  assert.equal(install?.command, "npx skills add author/tools -a codex");
  assert.deepEqual(install?.files, ["skills/tools/SKILL.md"]);
  assert.equal(await resolveExtensionInstall({ ...source, readme: source.readme.replace("author/tools", "other/tools") }), null);
  assert.equal(await resolveExtensionInstall({ ...source, readme: source.readme.replace("DeepSeek Harness", "Other") }), null);
  await assert.rejects(resolveExtensionInstall({ ...source, read: async () => null }), /Skill 文件/);
});

test("Python skill install binds the package, CLI entry point, DSH build target and target flag", async () => {
  const files: Record<string, string> = {
    "pyproject.toml": '[project]\nname = "cad"\n[project.scripts]\ncad = "cad.cli:main"',
    "skillproj.toml": '[skill]\nsource = "skill"\n[build]\ntargets = ["dsh"]\n[build.output]\ndsh = "dist/cad-dsh"',
    "skill/SKILL.md": "---\nname: cad\n---\n# CAD",
    "src/cad/cli.py": "from .skill import cli",
    "src/cad/skill/cli.py": 'install = commands.add_parser("install")\ninstall.add_argument("--target", required=True)',
  };
  const source = material('DSH supports the CAD skill.\n\npip install "cad[editor]"  # SDK\ncad skill install  # register', files);
  assert.equal((await resolveExtensionInstall(source))?.command, 'pip install "cad[editor]"\ncad skill install --target dsh');
  await assert.rejects(resolveExtensionInstall({ ...source, readme: source.readme.replace("cad[editor]", "other") }), /安装命令/);
  files["src/cad/skill/cli.py"] = "";
  await assert.rejects(resolveExtensionInstall(source), /安装参数/);
  files["skillproj.toml"] = files["skillproj.toml"].replace('"dsh"', '"other"');
  await assert.rejects(resolveExtensionInstall(source), /构建目标/);
});

test("provider CLI installation must match the published executable and the DSH deployment guide", async () => {
  const guide = "aiwg use all --provider deepseek-harness\nThe host loads .agents/skills/.";
  const doc = "docs/providers/deepseek-harness.md";
  const pkg = { name: "aiwg", bin: { aiwg: "bin/aiwg.mjs" } };
  const input = { ...material("npm i -g aiwg\n[DSH](" + doc + ")", {
    [doc]: guide, "bin/aiwg.mjs": "#!/usr/bin/env node",
  }), manifest: pkg };
  const install = await providerCliInstall(input, pkg);
  assert.equal(install?.command, "npm i -g aiwg\naiwg use all --provider deepseek-harness");
  assert.equal(install?.document?.text, guide);
  assert.equal(await providerCliInstall(input, { ...pkg, bin: { aiwg: "other.mjs" } }), null);
  assert.equal(await providerCliInstall({ ...input, read: async () => null }, pkg), null);
});

test("source installer binds a local link to one checked-out DSH bundle without running shell code", async () => {
  const command = "./scripts/install.sh";
  const script = [
    'PLUGIN="$ROOT/packages/panel"',
    '(cd "$ROOT" && pnpm exec dsh plugin --profile web add -w "@example/panel@link:$PLUGIN" >/dev/null)',
  ].join("\n");
  const files = {
    "scripts/install.sh": script,
    "packages/panel/package.json": JSON.stringify({ name: "@example/panel", dsh: { bundle: { patch: "./panel.yml" } } }),
    "packages/panel/panel.yml": "- insert:\n    - id: panel",
  };
  const guide = "DeepSeek Harness\n" + command;
  const install = await resolveExtensionInstall(material(guide, files));
  assert.equal(install?.command, command);
  assert.deepEqual(install?.files, Object.keys(files));
  const direct = material(guide, { ...files, "scripts/install.sh": "dsh plugin add -w ./packages/panel" });
  assert.deepEqual(await resolveExtensionInstall(direct), install);
  for (const other of [guide + " && echo hi", command, guide.replace("scripts", "../scripts")])
    assert.equal(await resolveExtensionInstall(material(other, files)), null);
  assert.equal(await resolveExtensionInstall(material(guide, files, "packages/panel")), null);
  for (const body of [script.replace("packages", ".."), script.replace("$PLUGIN", "$OTHER"),
    script.replace("@link:$PLUGIN", "@latest"), script + "\n" + script, "# " + script.replace("\n", "\n# ")])
    assert.equal(await resolveExtensionInstall(material(guide, { ...files, "scripts/install.sh": body })), null);
  await assert.rejects(resolveExtensionInstall(material(guide, { ...files, "scripts/install.sh": script.replace("@example", "@other") })), /清单/);
  await assert.rejects(resolveExtensionInstall(material(guide, { ...files, "packages/panel/panel.yml": "" })), /补丁/);
});

const panelAdd = "dsh plugin add ./packages/panel";
function installer(script: string) {
  return resolveExtensionInstall(material("DeepSeek Harness\n./install.sh", {
    "install.sh": script,
    "packages/panel/package.json": JSON.stringify({ name: "panel", dsh: { bundle: { patch: "panel.yml" } } }),
    "packages/panel/panel.yml": "- insert:\n    - id: panel",
  }));
}

test("installer rejects here-document text as installation evidence", async () => {
  for (const header of ["cat <<EOF", "cat <<-'EOF'", 'cat >guide <<"EOF"']) {
    assert.equal(await installer([header, panelAdd, "EOF"].join("\n")), null);
  }
});

test("installer rejects an unreachable command after exit", async () => {
  for (const stop of ["exit 0", "  exit 1 # aborted", "echo done; exit 0"]) {
    assert.equal(await installer(stop + "\n" + panelAdd), null);
  }
});

test("installer does not resolve a changed working directory against the repository root", async () => {
  for (const move of ["cd tools", 'cd "$ROOT/tools"', "pushd tools", "echo start && cd tools"]) {
    assert.equal(await installer(move + "\n" + panelAdd), null);
  }
});

test("installer distinguishes a helper exit, here-string and isolated subshell from main script changes", async () => {
  const script = [
    "fail_pair() {", "  exit 1", "}", '# exit 0', 'read -r name <<< "$NAME"',
    '(cd "$ROOT" && pnpm install)', panelAdd, "exit 0",
  ].join("\n");
  assert.equal((await installer(script))?.command, "./install.sh");
  assert.equal(await installer("example() {\n" + panelAdd + "\n}"), null);
});

test("panel instructions bind the input or search action to the verified npm target", () => {
  const pkg = { name: "dsh-panel", version: "1.2.3" };
  for (const [guide, expected] of [
    ["在 **插件 → 添加插件** 输入 `dsh-panel@1.2.3`。", "dsh-panel@1.2.3"],
    ["打开「设置 → 插件 → 添加插件」，输入 `dsh-panel`。", "dsh-panel"],
    ["在官方插件安装界面中输入 **`dsh-panel`** 进行安装并启用。", "dsh-panel"],
    ["在 Desktop 打开 **插件 → 添加插件**，选择 npm 官方源或 npmmirror，填写并安装：\n\n```text\ndsh-panel@1.2.3\n```", "dsh-panel@1.2.3"],
    ["桌面版也可以在插件页搜 `dsh-panel` 安装。", "dsh-panel"],
  ]) {
    const result = documentedNpmInstall(guide, pkg);
    assert.equal(result?.command, expected);
    assert.match(result!.environment, /无需在终端执行/);
  }
  for (const guide of [
    "插件 → 添加插件 输入 `dsh-panel-extra`。另见 `dsh-panel`",
    "插件 → 添加插件 输入 `dsh-panel@1.2.4`",
    "插件 → 添加插件 输入 `dsh-panel && echo hi`",
    "插件 → 添加插件 输入 `other`\n\n依赖 `dsh-panel`",
    "插件 → 添加插件 不要输入 `dsh-panel`",
    "插件页搜 `dsh-panel` 查看评分",
    "请勿在插件页搜 `dsh-panel` 安装",
    "插件 → 添加插件，填写并安装：\n```text\ndsh-panel\nother\n```",
  ]) assert.equal(documentedNpmInstall(guide, pkg), null, guide);
  assert.equal(documentedNpmInstall("插件 → 添加插件 输入 `dsh-panel`", null), null);
});

test("profile placeholders preserve the author's command and require a matching scoped package", () => {
  const pkg = { name: "@author/panel", version: "1.0.0" };
  for (const marker of ["<你的profile>", "<名字>", "<配置名>", "<profile>"]) {
    const command = "dsh plugin --profile " + marker + " add @author/panel";
    const result = documentedNpmInstall(command, pkg);
    assert.equal(result?.command, command);
    assert.ok(result?.environment.includes(marker));
  }
  for (const command of [
    "dsh plugin --profile <你的profile> add panel",
    "dsh plugin --profile <名字> add @other/panel",
    "dsh plugin --profile <名字> add @author/panel; echo hi",
    "dsh plugin --profile <$(whoami)> add @author/panel",
    "dsh plugin --profile <名字> add @author/panel@1.0.1",
  ]) assert.equal(documentedNpmInstall(command, pkg), null);
});
