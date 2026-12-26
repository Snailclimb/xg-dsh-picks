import { pluginIntroImageBase } from "../../src/data/plugin-media";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { eq, sql } from "drizzle-orm";
import { adminUser } from "../../src/server/admin/schema";
import { catalogDatabase, closeCatalogDatabase } from "../../src/server/catalog/db";
import { catalogCandidate, catalogErasedIdentity, catalogGroupRevision, catalogRelease, catalogReleaseState, catalogReview, type ReleaseInputPackage } from "../../src/server/catalog/schema";
import { erasedDigest } from "../../src/server/catalog/erased-identities";
import { independentInstallEvidence } from "../../src/server/catalog/admission";
import { readPublicCatalog } from "../../src/server/catalog/public-runtime";
import { runDaily } from "./daily";
import { admitList } from "./admit";
import { HttpClient } from "../data/http";
import { configSchema } from "../data/schema";
import config from "../data/config.json";
import { authorImage, prepareAdmission, resolveListed } from "./admission-source";
import type { CoverMaterial } from "./admission-cover";
import { MissingInstallGuide } from "./admission-install-review";
import type { AuthorCopy } from "./admission-author";

const sha = "a".repeat(40);
test("independent groups bind registry or checked-out installs to each unit's fixed documentation", () => {
  const repositoryUrl = "https://github.com/author/mono";
  const subpath = "packages/work";
  const sourceDocUrl = repositoryUrl + "/blob/" + sha + "/" + subpath + "/README.md";
  const mapping = { repositoryUrl, repoId: 1, subpath, files: ["README.md", "package.json", "cordis.patch.yml"],
    npm: { state: "unknown" as const, name: null, note: "源码安装", checkedAt: "2026-11-29" } };
  const unit = { id: "work", mapping, sourceDocUrl };
  for (const target of ["-w ./packages/work", "link:./packages/work"]) {
    const install = { command: "dsh plugin --profile web add " + target, environment: "作者仓库根目录" };
    assert.equal(independentInstallEvidence({ ...unit, install }).source, sourceDocUrl);
    assert.throws(() => independentInstallEvidence({ ...unit, install, sourceDocUrl: sourceDocUrl.replace(sha, "main") }));
    assert.throws(() => independentInstallEvidence({ ...unit, install, sourceDocUrl: sourceDocUrl.replace(subpath, "other") }));
    assert.throws(() => independentInstallEvidence({ ...unit, install, mapping: { ...mapping, files: ["package.json", "README.md"] } }));
    assert.throws(() => independentInstallEvidence({ ...unit, install: { ...install, command: install.command.replace(subpath, "elsewhere/work") } }));
  }
  assert.throws(() => independentInstallEvidence(unit));
  const npm = { ...mapping.npm, state: "confirmed" as const, name: "@author/work" };
  assert.match(independentInstallEvidence({ ...unit, mapping: { ...mapping, npm } }).evidence, /@author\/work/);
});
const names = ["below", "broken", "rejected", "erased", "image-failed", "valid", "rollback", "scheduled", "host-only", "internal", "unverified"];
const hostGuide = "普通用户可下载主项目，安装后在主界面中打开此面板。";
const readme = (name: string) => "把待办事项整理为清单，一眼看清还需要完成哪些工作。\n![清单](assets/list.png)\n\ndsh plugin add github:author/" + name;
function sourceHttp() {
  return new HttpClient(configSchema.parse(config), undefined, async input => {
    const url = new URL(String(input));
    const [, , owner, name, endpoint] = url.pathname.split("/");
    assert.equal(owner, "author");
    const id = names.indexOf(name) + 1;
    if (!id || name === "broken") return Response.json({}, { status: 404 });
    if (!endpoint) return Response.json({ id, private: false, html_url: "https://github.com/author/" + name,
      owner: { login: "author" }, default_branch: "main", stargazers_count: name === "below" ? 49 : 50,
      archived: false, pushed_at: null, license: null });
    if (name === "valid" && endpoint === "contents") {
      const path = url.pathname.split("/").pop();
      if (path === "package.json" || path === "icon.svg") return Response.json({ path, type: "file", encoding: "base64",
        content: Buffer.from(path === "package.json" ? '{"icon":"icon.svg"}' :
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><circle cx="24" cy="24" r="20"/></svg>').toString("base64") });
    }
    if (endpoint === "commits") return Response.json({ sha });
    if (endpoint === "git") return Response.json({ truncated: false, tree: [{ type: "blob", path: "README.md" }] });
    if (endpoint === "readme" && ["host-only", "internal", "unverified"].includes(name))
      return Response.json({ path: "README.md", type: "file", encoding: "base64", content: Buffer.from(hostGuide).toString("base64") });
    if (endpoint === "readme") return Response.json({ path: "README.md", type: "file", encoding: "base64",
      content: Buffer.from(name === "scheduled" ? readme(name).replace("![清单](assets/list.png)", "") : readme(name)).toString("base64") });
    return Response.json({}, { status: 404 });
  });
}

const writeCopy = async ({ repository }: { repository: string }): Promise<AuthorCopy> => ({
  name: repository.split("/")[1], summary: "把待办事项整理为清单，一眼看清还需要完成哪些工作。", shortDescription: "整理待办事项。",
  tags: ["清单", "任务"], category: "office", platforms: "DSH", requirements: "安装 DSH", limitations: "作者未说明",
  cost: "作者未说明", reasonToHold: "", command: "dsh plugin add github:" + repository,
  evidence: "把待办事项整理为清单，一眼看清还需要完成哪些工作。", image: repository === "author/scheduled" ? "" : "assets/list.png",
});

test("author evidence binds the install target, image and commit to one product", async () => {
  await assert.rejects(resolveListed("https://github.com/author", sourceHttp()), /仓库或插件目录链接/);
  const input = { repositoryUrl: "https://github.com/author/valid", subpath: "" };
  const quoted = "dsh plugin add 'github:author/valid#v1.0'";
  const quotedHttp = sourceHttp();
  const existing = quotedHttp.json.bind(quotedHttp);
  quotedHttp.json = async url => {
    const response = await existing(url);
    if (url.pathname.endsWith("/readme")) return { ...response, data: { ...(response.data as object),
      content: Buffer.from(readme("valid") + "\n" + quoted).toString("base64") } };
    return response;
  };
  const checked = await prepareAdmission(input, ["office"], quotedHttp, async m => ({ ...await writeCopy(m), command: quoted }));
  assert.equal(checked.item.fields.install?.command, quoted);
  await assert.rejects(prepareAdmission(input, ["office"], sourceHttp(), async m => ({
    ...await writeCopy(m), command: "dsh plugin add github:another/product",
  })), /安装命令/);
  assert.throws(() => authorImage("https://example.com/image.png", "![截图](https://example.com/image.png)", "author/valid", sha, "README.md", "main"), /代表图/);
  const { cover } = await prepareAdmission(input, ["office"], sourceHttp(), writeCopy);
  assert.equal(cover.candidates[0].url, "https://raw.githubusercontent.com/author/valid/" + sha + "/assets/list.png");
});

test("a linked installation guide can establish installation; an unread guide cannot establish absence", async () => {
  const source = { repositoryUrl: "https://github.com/author/valid", subpath: "" };
  const path = "docs/guide.md", command = "dsh plugin add github:author/valid";
  const overview = readme("valid").replace(command, "[使用说明](docs/guide.md)");
  function fixture(available: boolean) {
    const http = sourceHttp();
    const json = http.json.bind(http);
    http.json = async url => {
      const normal = await json(new URL("https://api.github.com/repos/author/valid"));
      const file = (path: string, text: string) => ({ ...normal, data: { type: "file", encoding: "base64", path,
        content: Buffer.from(text).toString("base64") } });
      if (url.pathname.includes("/git/trees/")) return { ...normal, data: { truncated: false,
        tree: ["README.md", path].map(path => ({ type: "blob", path })) } };
      if (url.pathname.endsWith("/readme")) return file("README.md", overview);
      if (url.pathname.endsWith("/" + path) && available) return file(path, command);
      return json(url);
    };
    return http;
  }
  const review = async ({ documents }: { documents: { path: string }[] }) => ({
    decision: documents.some(d => d.path === path) ? "documented" as const : "read" as const,
    paths: [path], path, quote: command, reason: "按作者的使用说明安装。",
  });
  const copy = async () => ({ ...await writeCopy({ repository: "author/valid" }), image: "" });
  const result = await prepareAdmission(source, ["office"], fixture(true), copy, undefined, review);
  assert.equal(result.item.fields.sourceDocUrl, source.repositoryUrl + "/blob/" + sha + "/" + path);
  assert.equal(result.item.fields.install?.command, command);
  await assert.rejects(prepareAdmission(source, ["office"], fixture(false), copy, undefined, review),
    error => error instanceof Error && !(error instanceof MissingInstallGuide) && error.message.includes("未能读取"));
});

const raw = process.env.CATALOG_ADMISSION_TEST_DATABASE_URL;
test("mixed list publishes visible entries, skips prior decisions and rolls back failed projections", { skip: !raw }, async () => {
  const url = new URL(raw!);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.pathname, "/dsh_catalog_admission_test");
  assert.ok(url.port);
  const dir = await mkdtemp(join(tmpdir(), "catalog-admission-test-"));
  process.env.DATABASE_URL = raw;
  process.env.DSH_DATA_REPORT_DIR = dir;
  process.env.PUBLIC_CATALOG_MODE = process.env.CATALOG_EDIT_MODE = "db";
  const db = catalogDatabase();
  try {
    await migrate(db, { migrationsFolder: "drizzle" });
    assert.equal((await db.select().from(catalogRelease)).length, 0);
    const pkg: ReleaseInputPackage = { schemaVersion: 1, baselineReleaseId: null, generatedAt: new Date().toISOString(),
      sourceCommit: sha, editorial: [], reviews: [], groups: [], icons: { authorLogos: {}, iconByPlugin: {} }, assets: {},
      observation: { id: "00000000-0000-4000-8000-000000000000", snapshot: { schemaVersion: 1, plugins: {}, repositories: {} } },
      selected: { pluginRevisionIds: [], groupRevisionIds: [] }, affectedPluginIds: [], dataFingerprint: sha };
    // No test needs the live GitHub avatar service.
    const avatar = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#128a90" } }).webp().toBuffer();
    const hash = createHash("sha256").update(avatar).digest("hex").slice(0, 12);
    pkg.observation.snapshot.authorAvatars = { author: { sourceUrl: "https://github.com/author.png?size=128",
      path: "/author-avatars/author-" + hash + ".webp", bytesBase64: avatar.toString("base64"), checkedAt: new Date().toISOString() } };
    await db.insert(catalogRelease).values({ id: "admission-test", sourceCommit: sha, inputPackage: pkg, dataFingerprint: "a".repeat(64) });
    await db.insert(catalogReleaseState).values({ id: true, activeReleaseId: "admission-test" });
    await db.insert(adminUser).values({ username: "admitter", name: "Test", email: "test@example.com", role: "admin" });
    const identity = { repoId: 3, repositoryUrl: "https://github.com/author/rejected", subpath: "" };
    await db.insert(catalogCandidate).values({ candidateId: "old-rejected", identity, status: "rejected" });
    await db.insert(catalogErasedIdentity).values({ digest: erasedDigest("plugin", "author-erased") });
    const services = { http: sourceHttp, writeCopy, reviewInstall: async ({ unit }: { unit: string }) => ({
      decision: unit.endsWith("/unverified") ? "unverified" as const : "missing" as const,
      paths: [], reason: unit.endsWith("/unverified") ? "作者另有安装指南待核实" : "文档只说明如何打开主项目内的面板。",
      path: "README.md", quote: hostGuide,
    }), upload: async (id: string, cover: CoverMaterial) => {
      if (id === "author-scheduled") assert.deepEqual(cover.candidates, []);
      if (id === "author-valid") assert.equal(cover.candidates.length, 1);
      if (id === "author-image-failed") throw new Error("OSS 上传失败");
      return { url: pluginIntroImageBase + id + ".webp", provenance: "测试代表图" };
    } };
    const fixture = join(dir, "sources.json");
    await writeFile(fixture, JSON.stringify({
      "/search/repositories": { body: { total_count: 3, incomplete_results: false,
        items: ["below", "scheduled", "host-only"].map(name => ({ id: names.indexOf(name) + 1, html_url: "https://github.com/author/" + name,
          description: "plugin", stargazers_count: name === "below" ? 49 : 50, archived: false })) } },
      "/-/v1/search": { body: { total: 0, objects: [] } },
    }));
    const scheduled = await runDaily({ due: true, publishAs: "admitter", fixtures: fixture },
      (sources, actor) => admitList(sources, actor, services));
    assert.ok(scheduled.admission);
    assert.deepEqual(scheduled.admission.rows.map(row => [row.input, row.status]), [["https://github.com/author/scheduled", "published"],
      ["https://github.com/author/host-only", "rejected"]]);
    assert.equal((await readPublicCatalog()).publicPlugin("author-scheduled")?.id, "author-scheduled");
    const needsInfoId = "prior-needs-info";
    await db.insert(catalogCandidate).values({ candidateId: needsInfoId, status: "needs-info",
      identity: { repoId: names.indexOf("internal") + 1, repositoryUrl: "https://github.com/author/internal", subpath: "" } });
    await db.insert(catalogReview).values({ candidateId: needsInfoId, status: "needs-info", version: 1, reason: "待查安装资料", actorType: "cli" });
    const checked = await admitList(["author/internal", "author/unverified", "author/internal"], "admitter", services);
    assert.deepEqual(checked.rows.map(row => row.status), ["rejected", "skipped", "skipped"]);
    assert.equal(checked.rows[0].candidateId, needsInfoId);
    assert.match(checked.rows[1].reason!, /待核实/);
    for (const row of [checked.rows[0], scheduled.admission.rows[1]]) {
      assert.match(row.reason!, /作者未提供面向普通 DSH 用户的独立安装说明/);
      assert.ok(row.reason!.includes("/blob/" + sha + "/README.md"));
      const [candidate] = await db.select().from(catalogCandidate).where(eq(catalogCandidate.candidateId, row.candidateId!));
      assert.equal(candidate.status, "rejected");
      const reviews = await db.select().from(catalogReview).where(eq(catalogReview.candidateId, candidate.candidateId));
      assert.equal(reviews.filter(entry => entry.status === "rejected" && entry.reason === row.reason).length, 1);
    }
    const batch = await admitList([...names.slice(0, 6), "valid"].map(n => "author/" + n), "admitter", services);
    assert.deepEqual(batch.rows.map(row => row.status), ["skipped", "skipped", "skipped", "skipped", "skipped", "published", "skipped"], JSON.stringify(batch));
    for (const [i, expected] of [ /49 Star/, /404/, /审核/, /永久删除/, /OSS/, /已收录/ ].entries())
      assert.match(batch.rows[i === 5 ? 6 : i].reason!, expected);
    const catalog = await readPublicCatalog();
    assert.deepEqual(catalog.publicPlugins.map(p => p.id).sort(), ["author-scheduled", "author-valid"]);
    assert.equal(catalog.publicPlugin("author-valid")?.metrics.github?.stars, 50);
    assert.equal(catalog.releaseId, batch.rows[5].releaseId);
    assert.equal(scheduled.admission.rows[0].iconSource?.kind, "author-avatar");
    assert.equal(batch.rows[5].iconSource?.kind, "project-logo");
    assert.ok(catalog.presentation.icons.authorLogos["author-valid"].path.startsWith("/api/catalog/logo/author-valid."));
    assert.ok(catalog.presentation.avatars?.author);
    assert.equal((await db.select().from(catalogRelease)).length, 3);

    // A source checkout can join the same independent group as a confirmed registry package.
    const monoHttp = () => new HttpClient(configSchema.parse(config), undefined, async input => {
      const url = new URL(String(input));
      const repo = "https://github.com/author/mono";
      const unit = url.pathname.includes("unit-b") ? "unit-b" : "unit-a";
      const manifest = { name: unit, version: "1.0.0", repository: { url: repo, directory: unit },
        dsh: { bundle: { patch: "cordis.patch.yml" } } };
      if (url.hostname === "registry.npmjs.org") return unit === "unit-b" ? Response.json({}, { status: 404 }) : Response.json(manifest);
      if (url.pathname.endsWith("/mono")) return Response.json({ id: 101, private: false, html_url: repo, owner: { login: "author" },
        default_branch: "main", stargazers_count: 50, archived: false, pushed_at: null });
      if (url.pathname.includes("/commits/")) return Response.json({ sha });
      if (url.pathname.endsWith("/cordis.patch.yml")) return Response.json({ path: unit + "/cordis.patch.yml",
        type: "file", encoding: "base64", content: Buffer.from("- insert: test\n").toString("base64") });
      const doc = url.pathname.includes("/readme/");
      const target = unit === "unit-b" ? "-w /path/to/" + unit : unit;
      const text = doc ? readme(unit).replace("github:author/" + unit, target) : JSON.stringify(manifest);
      return Response.json({ path: unit + "/" + (doc ? "README.md" : "package.json"), type: "file", encoding: "base64",
        content: Buffer.from(text).toString("base64") });
    });
    const mono = await admitList(["unit-a", "unit-b"].map(subpath => ({ repositoryUrl: "https://github.com/author/mono", subpath })),
      "admitter", { ...services, http: monoHttp, writeCopy: async m => ({ ...await writeCopy(m), name: m.subpath, command: m.subpath === "unit-b" ? "" : "dsh plugin add " + m.subpath }) });
    assert.deepEqual(mono.rows.map(r => r.status), ["published", "published"], JSON.stringify(mono));
    const [group] = await db.select().from(catalogGroupRevision);
    assert.equal(group.state, "published");
    assert.equal(group.fields.publicationMode, "independent");
    assert.deepEqual(group.fields.memberIds, ["author-mono-unit-a", "author-mono-unit-b"]);
    assert.match(String(group.fields.installationEvidence), /dsh plugin add -w \.\/unit-b/);
    assert.deepEqual(group.fields.sources, ["unit-a", "unit-b"].map(unit => "https://github.com/author/mono/blob/" + sha + "/" + unit + "/README.md"));
    // An unrelated baseline eligibility failure must also undo this item's approval and observation.
    await db.execute(sql`update catalog_observations set snapshot = jsonb_set(snapshot, '{repositories,6,repository,value,stars}', '1') where snapshot->'repositories' ? '6'`);
    const failed = await admitList(["author/rollback"], "admitter", services);
    assert.match(failed.rows[0].reason!, /低于统一收录/);
    assert.equal((await db.select().from(catalogCandidate)).length, 7);
    assert.equal((await db.select().from(catalogReleaseState))[0].activeReleaseId, mono.rows[1].releaseId);
  } finally {
    await closeCatalogDatabase();
    await rm(dir, { force: true, recursive: true });
  }
});

test("renamed npm sources must resolve to the same repository ID and package directory", async () => {
  const source = { repositoryUrl: "https://github.com/author/mono", subpath: "packages/unit" };
  const old = "https://github.com/author/before";
  const name = "@author/unit";
  const fixture = (previousId: number, directory = source.subpath, guide = readme("unit").replace("github:author/unit", name)) =>
    new HttpClient(configSchema.parse(config), undefined, async input => {
      const url = new URL(String(input));
      const manifest = { name, version: "1.0.0", repository: { url: old, directory }, dsh: { bundle: { patch: "bundle.yml" } } };
      if (url.hostname === "registry.npmjs.org") return Response.json(manifest);
      if (url.pathname.endsWith("/commits/main")) return Response.json({ sha });
      if (url.pathname.endsWith("/mono") || url.pathname.endsWith("/before")) return Response.json({
        id: url.pathname.endsWith("/before") ? previousId : 101, private: false, html_url: source.repositoryUrl,
        owner: { login: "author" }, default_branch: "main", stargazers_count: 50, archived: false, pushed_at: null,
      });
      if (url.pathname.includes("/git/trees/")) return Response.json({ truncated: false,
        tree: ["README.md", "package.json"].map(path => ({ type: "blob", path: source.subpath + "/" + path })) });
      const isDoc = url.pathname.includes("/readme/");
      return Response.json({ type: "file", path: source.subpath + (isDoc ? "/README.md" : "/package.json"), encoding: "base64",
        content: Buffer.from(isDoc ? guide : JSON.stringify(manifest)).toString("base64") });
    });
  const copy = async () => ({ ...await writeCopy({ repository: "author/unit" }), command: "" });
  const { item } = await prepareAdmission(source, ["office"], fixture(101), copy);
  assert.equal(item.fields.install?.command, "dsh plugin add @author/unit");
  await assert.rejects(prepareAdmission(source, ["office"], fixture(101, source.subpath, hostGuide), copy, undefined,
    async () => ({ decision: "missing", paths: [], path: source.subpath + "/README.md", quote: hostGuide,
      reason: "作者只说明如何运行主项目。" })), MissingInstallGuide);
  await assert.rejects(prepareAdmission(source, ["office"], fixture(102), copy), /NPM_MAPPING_CONFLICT/);
  await assert.rejects(prepareAdmission(source, ["office"], fixture(101, "other"), copy), /NPM_MAPPING_CONFLICT/);
});

test("a foreign namesake on npm cannot supply the install command, aliases or metrics for a GitHub checkout", async () => {
  const source = { repositoryUrl: "https://github.com/author/tools", subpath: "" };
  const name = "local-tools";
  const command = "./scripts/install.sh";
  const fixture = (guide: string, directory = "") => new HttpClient(configSchema.parse(config), undefined, async input => {
    const url = new URL(String(input));
    if (url.hostname === "registry.npmjs.org") return Response.json({ name, version: "1.0.0",
      repository: { url: "https://github.com/other/tools", directory } });
    if (url.pathname.endsWith("/commits/main")) return Response.json({ sha });
    if (url.pathname.endsWith("/tools")) {
      const owner = url.pathname.split("/")[2];
      return Response.json({ id: owner === "author" ? 101 : 102, private: false, html_url: "https://github.com/" + owner + "/tools",
        owner: { login: owner }, default_branch: "main", stargazers_count: 120, archived: false, pushed_at: null });
    }
    assert.equal(url.searchParams.get("ref"), sha);
    const path = url.pathname.endsWith("/readme") ? "README.md" : url.pathname.split("/contents/")[1];
    const files: Record<string, string> = {
      "README.md": readme("tools").replace("dsh plugin add github:author/tools", "DeepSeek Harness\n" + guide),
      "package.json": JSON.stringify({ name, private: true }),
      "scripts/install.sh": 'UNIT="$ROOT/packages/unit"\ndsh plugin add -w "unit@link:$UNIT"',
      "packages/unit/package.json": JSON.stringify({ name: "unit", dsh: { bundle: { patch: "unit.yml" } } }),
      "packages/unit/unit.yml": "- insert:\n    - id: unit",
    };
    return Response.json({ type: "file", path, encoding: "base64", content: Buffer.from(files[path]).toString("base64") });
  });
  const copy = async () => ({ ...await writeCopy({ repository: "author/tools" }), command: "" });
  for (const install of [command, "dsh plugin add github:author/tools"]) {
    const { item } = await prepareAdmission(source, ["office"], fixture(install, install === command ? "" : "packages/other"), copy);
    assert.equal(item.fields.install?.command, install);
    assert.equal(item.mapping.npm.name, null);
    assert.match(item.mapping.npm.note, /other\/tools/);
    assert.deepEqual(item.fields.aliases, []);
    if (install === command) assert.ok(item.reason.includes("/blob/" + sha + "/packages/unit/unit.yml"));
  }
  await assert.rejects(prepareAdmission({ ...source, npmPackage: name }, ["office"], fixture(command), copy), /NPM_MAPPING_CONFLICT/);
  await assert.rejects(prepareAdmission(source, ["office"], fixture("dsh plugin add " + name), copy), /NPM_MAPPING_CONFLICT/);
  await assert.rejects(prepareAdmission(source, ["office"], fixture(command), async () =>
    ({ ...await copy(), command: "dsh plugin add " + name })), /安装命令/);
});

test("verified panel and profile instructions reach the published fields only for the checked npm unit", async () => {
  const source = { repositoryUrl: "https://github.com/author/valid", subpath: "", npmPackage: "@author/panel" };
  const panel = "在官方插件安装界面中输入 **`@author/panel@1.2.3`** 进行安装并启用。";
  const profile = "dsh plugin --profile <你的profile> add @author/panel";
  function fixture(instruction: string, version = "1.2.3", directory = "") {
    const http = sourceHttp();
    const json = http.json.bind(http);
    const manifest = { name: source.npmPackage, version: "1.2.3", dsh: { bundle: { patch: "./panel.yml" } } };
    http.json = async url => {
      const base = await json(new URL(source.repositoryUrl.replace("github.com/", "api.github.com/repos/")));
      if (url.hostname === "registry.npmjs.org") return { ...base, data: { ...manifest, version,
        repository: { url: source.repositoryUrl, directory } } };
      if (url.pathname.endsWith("/readme") || url.pathname.endsWith("/package.json")) {
        assert.equal(url.searchParams.get("ref"), sha);
        const guide = url.pathname.endsWith("/readme");
        const text = guide ? readme("valid").replace("dsh plugin add github:author/valid", instruction) : JSON.stringify(manifest);
        return { ...base, data: { type: "file", path: guide ? "README.md" : "package.json",
          encoding: "base64", content: Buffer.from(text).toString("base64") } };
      }
      return json(url);
    };
    return http;
  }
  const copy = async () => ({ ...await writeCopy({ repository: "author/valid" }), command: "" });
  for (const [guide, expected] of [[panel, "@author/panel@1.2.3"], [profile, profile]]) {
    const { item } = await prepareAdmission(source, ["office"], fixture(guide), async material => {
      assert.equal(material.verifiedInstall?.command, expected);
      return copy();
    });
    assert.equal(item.fields.install?.command, expected);
    assert.equal(item.fields.sourceDocUrl, source.repositoryUrl + "/blob/" + sha + "/README.md");
    assert.equal(item.mapping.npm.name, source.npmPackage);
  }
  await assert.rejects(prepareAdmission(source, ["office"], fixture(panel, "1.2.4"), copy, undefined,
    async () => ({ decision: "documented", paths: [], path: "README.md", quote: panel, reason: "安装说明" })), /安装方式待核实/);
  await assert.rejects(prepareAdmission(source, ["office"], fixture(panel, "1.2.3", "other"), copy), /NPM_MAPPING_CONFLICT/);
  await assert.rejects(prepareAdmission(source, ["office"], fixture(panel), async () =>
    ({ ...await copy(), command: "dsh plugin add @other/panel" })), /安装命令/);
});
