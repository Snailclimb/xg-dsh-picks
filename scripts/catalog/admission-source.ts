import { posix } from "node:path";
import { z } from "zod";
import { shanghaiDay } from "../../src/lib/collection-date";
import type { Admission, AdmissionSource } from "../../src/server/catalog/admission";
import { pluginIntroImageBase } from "../../src/data/plugin-media";
import config from "../data/config.json";
import { HttpClient, SourceError } from "../data/http";
import { configSchema, editorialRecord, npmName, relativePath, repoSlug } from "../data/schema";
import { githubUrl, npmUrl, parseHead, parseNpmLatest, parseNpmRepository, parseRepository } from "../data/sources";
import { prepareCopy } from "./admission-author";
import { documentedNpmInstall, providerCliInstall, resolveExtensionInstall, type ExtensionInstall } from "./admission-install";
import { checkInstallGuides, reviewInstall } from "./admission-install-review";
import { packageIcon } from "./admission-icon";
import { authorImage, imageCandidates, readmeLogo } from "./admission-images";
export { authorImage } from "./admission-images";

export type ListedSource = { repositoryUrl: string; subpath: string; npmPackage?: string; repoId?: number | null; ref?: string };
export function admissionHttp() {
  return new HttpClient(configSchema.parse(config), process.env.GITHUB_TOKEN || process.env.GH_TOKEN);
}
async function optionalJson(http: HttpClient, url: URL) {
  try { return (await http.json(url)).data; }
  catch (e) { if (e instanceof SourceError && e.code === "HTTP_404") return null; throw e; }
}
function repositoryInput(value: string): ListedSource | null {
  if (/^[\w.-]+\/[\w.-]+$/.test(value)) value = "https://github.com/" + value;
  if (!value.startsWith("https://github.com/")) return null;
  const url = new URL(value);
  const [owner, name, kind, ref, ...rest] = url.pathname.slice(1).replace(/\/$/, "").split("/");
  const slug = owner && name && repoSlug("https://github.com/" + owner + "/" + name);
  if (!slug || (kind && (kind !== "tree" || !ref))) throw new Error("请提供作者仓库或插件目录链接");
  return { repositoryUrl: "https://github.com/" + slug, subpath: relativePath.parse(rest.map(decodeURIComponent).join("/")), ref };
}

export async function resolveListed(value: string, http: HttpClient): Promise<ListedSource> {
  const direct = repositoryInput(value);
  if (direct) return direct;
  const name = value.replace(/^https:\/\/www\.npmjs\.com\/package\//, "").replace(/^npm:/, "");
  const explicitNpm = name !== value || name.startsWith("@");
  const pkg = npmName.safeParse(name);
  let byNpm: ListedSource | null = null;
  if (pkg.success) {
    const data = await optionalJson(http, new URL(npmUrl(name).href + "/latest"));
    if (data) {
      const latest = z.object({ name: z.literal(name), repository: z.unknown() }).parse(data);
      const location = parseNpmRepository(latest.repository);
      if (!location) throw new Error("npm 包未指向可核实的 GitHub 作者仓库");
      byNpm = { repositoryUrl: location.repositoryUrl, subpath: location.directory, npmPackage: name };
    }
  }
  if (explicitNpm) {
    if (byNpm) return byNpm;
    throw new Error("找不到指定的 npm 包");
  }
  if (!/^[\p{L}\p{N} _.\-]{1,120}$/u.test(name)) throw new Error("无法识别插件名称或来源，请提供作者仓库");
  const url = githubUrl("search", "repositories");
  url.searchParams.set("q", name + " in:name");
  url.searchParams.set("per_page", "100");
  const result = z.object({ total_count: z.number(), incomplete_results: z.boolean(),
    items: z.array(z.object({ name: z.string(), html_url: z.string() })) }).parse((await http.json(url)).data);
  const matches = result.items.filter(x => x.name.toLowerCase() === name.toLowerCase());
  if (result.incomplete_results || result.total_count > result.items.length || matches.length > 1 ||
    (byNpm && matches.some(x => x.html_url.toLowerCase() !== byNpm.repositoryUrl.toLowerCase())))
    throw new Error("名称匹配不唯一或搜索不完整，请提供作者仓库或 npm:包名");
  if (byNpm) return byNpm;
  if (matches.length) return { repositoryUrl: matches[0].html_url, subpath: "" };
  throw new Error("未找到同名作者仓库，请提供链接");
}

const content = z.object({ type: z.literal("file"), path: relativePath, encoding: z.literal("base64"), content: z.string() });
function readFileResponse(raw: unknown) {
  const f = content.parse(raw);
  return { path: f.path, text: Buffer.from(f.content, "base64").toString("utf8") };
}

export async function prepareAdmission(source: ListedSource, categories: string[], http: HttpClient,
  writeCopy = prepareCopy, precheck?: (item: AdmissionSource) => void | Promise<void>, review = reviewInstall) {
  const slug = repoSlug(source.repositoryUrl);
  if (!slug) throw new Error("作者仓库 URL 无效");
  const repositoryUrl = githubUrl("repos", ...slug.split("/"));
  const checkedAt = new Date().toISOString();
  const details = await optionalJson(http, repositoryUrl);
  if (!details) throw new Error("作者仓库读取失败（HTTP 404）：" + source.repositoryUrl);
  if (!z.object({ private: z.literal(false) }).safeParse(details).success) throw new Error("无法确认作者仓库为公开仓库");
  const repo = parseRepository(details);
  const canonical = repoSlug(repo.canonicalRepositoryUrl)!;
  if (source.repoId && source.repoId !== repo.repoId) throw new Error("仓库数值 ID 与筛选结果冲突");
  if (repo.stars < config.minRepositoryStars) throw new Error(`仓库 ${repo.stars} Star，低于 ${config.minRepositoryStars} Star`);
  const subpath = relativePath.parse(source.subpath);
  const id = [canonical, subpath].filter(Boolean).join("-").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!/^[a-z0-9][a-z0-9-]{0,119}$/.test(id)) throw new Error("无法确定有效的永久插件 ID");
  await precheck?.({ id, names: [], mapping: { repoId: repo.repoId, repositoryUrl: repo.canonicalRepositoryUrl,
    subpath, npm: { name: source.npmPackage ?? null } } });
  const root = ["repos", ...canonical.split("/")];
  const sha = parseHead((await http.json(githubUrl(...root, "commits", repo.defaultBranch))).data).sha;
  if (source.ref && ![sha, repo.defaultBranch].includes(source.ref)) throw new Error("目录链接与当前默认分支版本不同，请核对安装来源");
  const pinned = (...parts: string[]) => { const url = githubUrl(...root, ...parts); url.searchParams.set("ref", sha); return url; };
  const location = subpath ? subpath.split("/") : [];
  const readme = await optionalJson(http, pinned("readme", ...location));
  const doc = readme ? readFileResponse(readme) : null;
  if (doc && posix.dirname(doc.path) !== (subpath || ".")) throw new Error("未找到该安装单元的作者 README");
  const date = shanghaiDay(checkedAt);
  const pkgFile = await optionalJson(http, pinned("contents", ...location, "package.json"));
  const packageDoc = pkgFile ? readFileResponse(pkgFile) : null;
  if (packageDoc && packageDoc.path !== posix.join(subpath, "package.json")) throw new Error("作者清单不属于本安装目录");
  const manifest = packageDoc ? JSON.parse(packageDoc.text) : null;
  if (source.npmPackage && source.npmPackage !== manifest?.name) throw new Error("npm 包名与作者 package.json 不一致");
  const pkgName = npmName.safeParse(manifest?.name);
  const installMaterial = { readme: doc?.text ?? "", canonical, subpath, manifest, read: async (path: string) => {
    const safe = relativePath.parse(path);
    const raw = await optionalJson(http, pinned("contents", ...safe.split("/")));
    if (!raw) return null;
    const file = readFileResponse(raw);
    if (file.path !== safe) throw new Error("安装依据的文件路径与作者仓库不符");
    return file.text;
  } };
  let provider: ExtensionInstall | null = null;
  let verifiedNpm: string | null = null;
  let verifiedVersion: string | undefined;
  let unrelatedNpm: string | null = null;
  let nonBundlePackage = false;
  if (pkgName.success) {
    const latest = await optionalJson(http, new URL(npmUrl(pkgName.data).href + "/latest"));
    if (latest) {
      const repositoryUrls = [source.repositoryUrl, repo.canonicalRepositoryUrl];
      const registry = parseNpmRepository(z.object({ repository: z.unknown() }).parse(latest).repository);
      const nameMatches = z.object({ name: z.literal(pkgName.data) }).safeParse(latest).success;
      if (registry && !repositoryUrls.some(url => url.toLowerCase() === registry.repositoryUrl.toLowerCase())) {
        const oldSlug = repoSlug(registry.repositoryUrl)!;
        const previous = await optionalJson(http, githubUrl("repos", ...oldSlug.split("/")));
        if (previous && parseRepository(previous).repoId === repo.repoId) repositoryUrls.push(registry.repositoryUrl);
        else if (previous && !source.npmPackage && nameMatches)
          unrelatedNpm = pkgName.data + " → " + registry.repositoryUrl + (registry.directory ? "/" + registry.directory : "");
      }
      const registryMatches = nameMatches && registry?.directory === subpath &&
        repositoryUrls.some(url => url.toLowerCase() === registry.repositoryUrl.toLowerCase());
      if (!manifest?.dsh?.bundle?.patch && registryMatches) {
        provider = await providerCliInstall(installMaterial, latest);
        nonBundlePackage = !provider;
      } else if (!unrelatedNpm) {
        const checked = parseNpmLatest(latest, { name: pkgName.data, directory: subpath, repositoryUrls });
        if (!manifest?.dsh?.bundle?.patch) throw new Error("作者当前 package.json 缺少 npm 声明的 DSH 安装入口");
        verifiedNpm = checked.name;
        if (checked.version === manifest.version) verifiedVersion = checked.version;
      }
    }
  }
  if (source.npmPackage && !verifiedNpm && !provider && !nonBundlePackage) throw new Error("无法核实指定 npm 包的 DSH 安装映射");
  const mapping: Admission["mapping"] = { repositoryUrl: repo.canonicalRepositoryUrl, repoId: repo.repoId, subpath,
    files: [...(doc ? [posix.basename(doc.path)] : []), ...(pkgFile ? ["package.json"] : [])],
    npm: verifiedNpm ? { state: "confirmed", name: verifiedNpm, note: "已核对作者清单与 registry 安装单元", checkedAt: date } :
      { state: "unknown", name: null, note: unrelatedNpm ? "已排除异仓同名 npm 包：" + unrelatedNpm : "按作者仓库安装，未核实 npm 映射", checkedAt: date } };
  if (verifiedNpm && verifiedNpm !== source.npmPackage) await precheck?.({ id, mapping, names: [verifiedNpm] });
  const blob = (path: string) => repo.canonicalRepositoryUrl + "/blob/" + sha + "/" + path.split("/").map(encodeURIComponent).join("/");
  const npmTarget = verifiedNpm ? { name: verifiedNpm, version: verifiedVersion } : null;
  let extension = provider ?? await resolveExtensionInstall(installMaterial);
  const commandLines = (text: string) => text.split(/\r?\n/).map(line => line.trim().replace(/^\$\s+/, "").replace(/^`|`$/g, ""));
  const commandTarget = (command: string) => /^dsh\s+plugin\s+(?:--profile\s+[\w-]+\s+)?add\s+(\S+)(?:\s+--profile\s+[\w-]+)?$/.exec(command)?.[1]
    ?.replace(/^(['"])([^'"]+)\1$/, "$2");
  function matchesUnit(command: string) {
    const target = commandTarget(command);
    if (!target) return false;
    const github = /^(?:github:|https:\/\/github\.com\/)([\w.-]+\/[\w.-]+)(?:#[\w./-]+)?$/.exec(target);
    return (verifiedNpm && (target === verifiedNpm || target.startsWith(verifiedNpm + "@") &&
      /^[a-zA-Z0-9.^~_-]+$/.test(target.slice(verifiedNpm.length + 1)))) ||
      (github && !subpath && github[1].toLowerCase() === canonical.toLowerCase());
  }
  let installDoc = extension?.document ?? doc;
  let documentedCommand = commandLines(installDoc?.text ?? "").find(matchesUnit);
  if (!extension && !documentedCommand) extension = documentedNpmInstall(installDoc?.text ?? "", npmTarget);
  if (!extension && !documentedCommand) {
    if (unrelatedNpm) throw new SourceError("NPM_MAPPING_CONFLICT");
    const treeUrl = githubUrl(...root, "git", "trees", sha);
    treeUrl.searchParams.set("recursive", "1");
    const tree = z.object({ truncated: z.literal(false), tree: z.array(z.object({ type: z.string(), path: z.string() })) })
      .safeParse((await http.json(treeUrl)).data);
    if (!tree.success) throw new Error("作者仓库文件列表不完整，独立安装说明待核实");
    const paths = tree.data.tree.filter(file => file.type === "blob").map(file => file.path);
    if (subpath && !paths.some(path => path.startsWith(subpath + "/"))) throw new Error("无法核实指定的安装目录：" + subpath);
    const documents = [...(doc ? [doc] : []), ...(packageDoc ? [packageDoc] : [])];
    for (const path of paths.filter(path => /^(?:readme(?:\.[\w-]+)?|install(?:ation)?|setup)\.(?:mdx?|rst|txt)$/i.test(path))) {
      if (documents.some(file => file.path === path)) continue;
      const text = await installMaterial.read(path);
      if (!text) throw new Error("作者安装资料未能读取：" + path);
      documents.push({ path, text });
    }
    const homepage = z.object({ homepage: z.string() }).safeParse(details);
    const checked = await checkInstallGuides({ id, names: [], mapping: { ...mapping, npm: { name: verifiedNpm ?? source.npmPackage ?? null } } },
      paths, documents, homepage.success ? homepage.data.homepage : null, installMaterial.read, blob, review);
    installDoc = checked.doc;
    documentedCommand = commandLines(checked.quote).find(matchesUnit);
    if (!documentedCommand) extension = documentedNpmInstall(checked.quote, npmTarget);
    if (!extension && !documentedCommand) throw new Error("作者提供了独立安装说明，安装方式待核实：" + blob(installDoc.path));
  }
  if (source.npmPackage && !verifiedNpm && !provider) throw new Error("无法核实指定 npm 包的 DSH 安装映射");
  if (!installDoc) throw new Error("独立安装说明待核实");
  const authorDoc = doc ?? installDoc;
  const sourceDocUrl = blob(installDoc.path);
  mapping.documentation = installDoc.path;
  if (provider) mapping.npm.note = "npm 提供作者 CLI，由 CLI 安装工作区适配。";
  for (const path of [installDoc.path, ...(extension?.files ?? [])]) {
    const relative = subpath ? posix.relative(subpath, path) : path;
    if (relativePath.safeParse(relative).success && !mapping.files.includes(relative)) mapping.files.push(relative);
  }
  const imageContext = { doc: installDoc, canonical, sha, branch: repo.defaultBranch, subpath };
  let images = imageCandidates({ ...imageContext, rootDoc: null });
  if (subpath) {
    const raw = await optionalJson(http, pinned("readme"));
    const rootDoc = raw ? readFileResponse(raw) : null;
    if (rootDoc && posix.dirname(rootDoc.path) === ".")
      images = imageCandidates({ ...imageContext, rootDoc });
  }
  const copy = await writeCopy({ readme: (installDoc !== authorDoc ? installDoc.text + "\n\n" + authorDoc.text : authorDoc.text).slice(0, 60_000), categories, repository: canonical, subpath,
    verifiedNpm, verifiedInstall: extension ? { command: extension.command, environment: extension.environment } : undefined, images });
  if (copy.reasonToHold.trim()) throw new Error(copy.reasonToHold);
  const evidence = copy.evidence.trim();
  if (evidence.length < 8 || !(authorDoc.text.includes(evidence) || installDoc.text.includes(evidence)) || !/[\u3400-\u9fff]/.test(copy.summary) ||
      !/[\u3400-\u9fff]/.test(copy.shortDescription)) throw new Error("中文介绍或作者原文依据不足");
  const command = copy.command.trim() || extension?.command || documentedCommand;
  if (!command || (command !== extension?.command && (!matchesUnit(command) || !commandLines(installDoc.text).includes(command))))
    throw new Error("作者资料缺少与该安装单元一致的安装命令");
  let selected = images.find(entry => entry.url === copy.image);
  if (copy.image.trim() && !selected) {
    const url = authorImage(copy.image, authorDoc.text, canonical, sha, authorDoc.path, repo.defaultBranch);
    selected = images.find(entry => entry.url === url.href);
    if (!selected) throw new Error("代表图与已核实的作者资料不符");
  }
  const fields = { name: copy.name, author: repo.owner, summary: copy.summary, shortDescription: copy.shortDescription,
    aliases: verifiedNpm && verifiedNpm !== copy.name ? [verifiedNpm] : [], category: copy.category, tags: copy.tags,
    platforms: copy.platforms, cost: copy.cost, requirements: copy.requirements, limitations: copy.limitations,
    infoSource: "作者仓库 README", sourceDocUrl, sourceCheckedAt: date,
    ...(command ? { install: { command, environment: extension && command === extension.command ? extension.environment : copy.requirements } } : {}), introImageUrl: pluginIntroImageBase + id + ".webp" };
  if (!categories.includes(copy.category)) throw new Error("分类未启用：" + copy.category);
  const validated = editorialRecord.parse({ id, candidateId: "candidate-check", verification: "已收录", publicationStatus: "published",
    ...fields, mapping });
  const item: Admission = { id, mapping, fields: { ...fields, tags: validated.tags },
    reason: [sourceDocUrl, command, ...(extension?.files.map(blob) ?? []), evidence.slice(0, 600)].join("\n"),
    repository: { sourceUrl: repositoryUrl.href, fetchedAt: checkedAt, lastSuccessAt: checkedAt, status: "ok", errorCode: null, value: repo } };
  const candidates = selected ? [selected, ...images.filter(entry => entry !== selected)] : images;
  const icon = await packageIcon(manifest, subpath, path => optionalJson(http, pinned("contents", ...path.split("/"))),
    blob, copy.name, date, readmeLogo(doc, canonical, sha, repo.defaultBranch, subpath,
      [copy.name, verifiedNpm ?? "", subpath ? posix.basename(subpath) : canonical.split("/")[1]]));
  return { item, icon, cover: { candidates, name: copy.name, summary: copy.summary, evidence, sourceDocUrl } };
}
