import assert from "node:assert/strict";
import test from "node:test";
import { providerCliInstall, resolveExtensionInstall } from "./admission-install";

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
