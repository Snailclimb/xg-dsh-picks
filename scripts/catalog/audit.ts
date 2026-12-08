import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { catalogDatabase, closeCatalogDatabase } from "../../src/server/catalog/db";
import { activeBaseline } from "../../src/server/catalog/store";
import type { ReleaseInputPackage } from "../../src/server/catalog/schema";
import { registryFromPackage } from "../../src/server/catalog/category-validation";
import { groupPluginIds } from "../../src/lib/directory";
import { shanghaiDay } from "../../src/lib/collection-date";
import { checkEditorial } from "../data/catalog";
import { checkDirectoryGroups } from "../data/groups";
import { publicationEligibilityProblems } from "../data/publication-eligibility";
import { directoryGroups, editorialRecord, identityKey, repoSlug, type Editorial, type Observations } from "../data/schema";
import { githubUrl, parseRepository } from "../data/sources";
import { admissionHttp } from "./admission-source";

type Issue = { status: "不符合" | "待核实"; rule: string; reason: string };
type RepositorySample = NonNullable<Observations["repositories"][string]["repository"]>;
const auditMinStars = 100;

/** Subtract two calendar months, clamping to the last day of the target month. */
export function activityCutoff(asOf: string) {
  const [year, month, day] = shanghaiDay(asOf).split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month - 2, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 3, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

async function currentRepository(url: string, http: ReturnType<typeof admissionHttp>): Promise<RepositorySample> {
  const slug = repoSlug(url);
  if (!slug) throw new Error("作者仓库地址无效");
  const endpoint = githubUrl("repos", ...slug.split("/"));
  const { data } = await http.json(endpoint);
  if (!data || typeof data !== "object" || !("private" in data) || data.private !== false)
    throw new Error("无法核实公开作者仓库");
  const now = new Date().toISOString();
  return { sourceUrl: endpoint.href, fetchedAt: now, lastSuccessAt: now, status: "ok", errorCode: null, value: parseRepository(data) };
}

function message(error: unknown) {
  return error instanceof Error ? error.message : "校验失败";
}

export async function auditRelease(pkg: ReleaseInputPackage, snapshotOnly: boolean, lookup = currentRepository,
  asOf = snapshotOnly ? pkg.generatedAt : new Date().toISOString()) {
  const cutoff = activityCutoff(asOf);
  const entries: Editorial[] = [];
  const invalid: { id: string; name: string; issues: Issue[] }[] = [];
  for (const raw of pkg.editorial) {
    if (raw && typeof raw === "object" && "publicationStatus" in raw && raw.publicationStatus !== "published") continue;
    const parsed = editorialRecord.safeParse(raw);
    if (parsed.success) entries.push(parsed.data);
    else {
      const id = raw && typeof raw === "object" && "id" in raw ? String(raw.id) : "缺少 ID";
      invalid.push({ id, name: id, issues: parsed.error.issues.map(i => ({
        status: "不符合", rule: "发布资料", reason: i.path.join(".") + " " + i.message,
      })) });
    }
  }

  const rows = entries.map(entry => ({ id: entry.id, name: entry.name, author: entry.author, category: entry.category, repository: entry.mapping.repositoryUrl,
    subpath: entry.mapping.subpath, npm: entry.mapping.npm.name,
    stars: null as number | null, pushedAt: null as string | null, suiteParentId: null as string | null,
    checkedAt: null as string | null, issues: [] as Issue[] }));
  const catalogIssues: Issue[] = [];
  const active = new Set(registryFromPackage(pkg).filter(x => !x.redirectTo).map(x => x.id));
  const http = admissionHttp();
  const samples = new Map<string, RepositorySample | string>();
  const identities = new Map<string, number[]>();
  for (const [index, e] of entries.entries()) {
    const row = rows[index];
    const flag = (rule: string, reason: string, status: Issue["status"] = "不符合") => row.issues.push({ status, rule, reason });
    for (const key of ["id:" + e.id, "repo:" + identityKey(e.mapping), "url:" + e.mapping.repositoryUrl.toLowerCase() + ":" + e.mapping.subpath,
      ...(e.mapping.npm.name ? ["npm:" + e.mapping.npm.name] : [])]) {
      const seen = identities.get(key) ?? [];
      seen.push(index);
      identities.set(key, seen);
    }
    try { checkEditorial([e], pkg.reviews.filter(r => r.candidateId === e.candidateId || r.pluginId === e.id)); }
    catch (err) { flag("审核映射", message(err)); }
    if (!active.has(e.category)) flag("分类", "分类未启用：" + e.category);
    if (!e.sourceDocUrl) flag("作者依据", "缺少固定提交的作者文档", "待核实");
    if (!e.introImageUrl || !e.shortDescription) flag("介绍资料", [!e.introImageUrl && "缺代表图", !e.shortDescription && "缺一句话介绍"].filter(Boolean).join("、"));
    const repoKey = String(e.mapping.repoId);
    let sample: RepositorySample | string | undefined;
    if (snapshotOnly) sample = pkg.observation.snapshot.repositories[repoKey]?.repository;
    else {
      const url = e.mapping.repositoryUrl.toLowerCase();
      if (!samples.has(url)) {
        try { samples.set(url, await lookup(e.mapping.repositoryUrl, http)); }
        catch (err) { samples.set(url, message(err)); }
      }
      sample = samples.get(url);
    }
    if (!sample || typeof sample === "string" || sample.status === "error" || !sample.value || !sample.lastSuccessAt)
      flag("仓库指标", typeof sample === "string" ? sample : "缺少成功观测", "待核实");
    else if (sample.value.repoId !== e.mapping.repoId)
      flag("仓库身份", "作者仓库 ID 与发布映射不一致，需重新核实指标");
    else {
      row.stars = sample.value.stars;
      row.pushedAt = sample.value.repositoryPushedAt;
      row.checkedAt = sample.lastSuccessAt;
      const evidence: Observations = { schemaVersion: 1, plugins: {}, repositories: { [repoKey]: { repository: sample } } };
      const publicationIssues = publicationEligibilityProblems([e], evidence);
      if (row.stars < auditMinStars)
        flag("Star", [`仓库 ${row.stars} Star，低于存量审核线 ${auditMinStars} Star`, ...publicationIssues.map(i => i.message)].join("；"));
      else for (const issue of publicationIssues) flag("Star", issue.message);
      if (!row.pushedAt) flag("仓库活跃度", "GitHub 未返回最近推送时间", "待核实");
      else if (shanghaiDay(row.pushedAt) < cutoff)
        flag("仓库活跃度", `最近推送于 ${shanghaiDay(row.pushedAt)}，早于 ${cutoff}，已超过两个自然月`);
    }
  }
  for (const [key, indexes] of identities) if (indexes.length > 1)
    for (const index of indexes) rows[index].issues.push({ status: "不符合", rule: "重复身份", reason: key });

  const memberships = new Map<string, string[]>();
  const groupIds = new Set<string>();
  for (const raw of pkg.groups) {
    const parsed = directoryGroups.element.safeParse(raw);
    if (!parsed.success) {
      catalogIssues.push({ status: "不符合", rule: "分组结构", reason: parsed.error.message });
      continue;
    }
    const g = parsed.data;
    const ids = new Set(groupPluginIds(g));
    for (const id of ids) memberships.set(id, [...(memberships.get(id) ?? []), g.id]);
    const issues: Issue[] = [];
    if (groupIds.has(g.id) || rows.some(r => r.id === g.id)) issues.push({ status: "不符合", rule: "分组 ID", reason: "重复 ID：" + g.id });
    groupIds.add(g.id);
    try { checkDirectoryGroups([g], entries.filter(e => ids.has(e.id))); }
    catch (err) { issues.push({ status: "不符合", rule: "分组关系", reason: message(err) }); }
    if (!g.publicationMode || !g.installationEvidence)
      issues.push({ status: "待核实", rule: "安装粒度", reason: "历史分组缺少明确的安装方式或依据：" + g.id });
    for (const row of rows) if (ids.has(row.id)) {
      row.issues.push(...issues);
      if (g.publicationMode === "suite" && g.parentPluginId && row.id !== g.parentPluginId && !g.standaloneIds?.includes(row.id))
        row.suiteParentId = g.parentPluginId;
    }
    catalogIssues.push(...issues.map(issue => ({ ...issue, reason: g.id + "：" + issue.reason })));
  }
  for (const [i, e] of entries.entries()) {
    const groups = memberships.get(e.id) ?? [];
    if (groups.length > 1 || (!groups.length && entries.some((other, j) => j !== i && other.mapping.repoId === e.mapping.repoId && e.mapping.repoId !== null)))
      rows[i].issues.push({ status: "不符合", rule: "分组关系", reason: groups.length ? "重复分组：" + groups.join("、") : "同仓库多个发布条目缺少分组" });
  }
  return { rows: [...rows, ...invalid], catalogIssues, auditCriteria: { asOf, minStars: auditMinStars, earliestPushDay: cutoff, timezone: "Asia/Shanghai" } };
}

async function main() {
  const { values } = parseArgs({ options: { snapshot: { type: "boolean" }, all: { type: "boolean" }, status: { type: "boolean" } } });
  if (!process.env.DATABASE_URL) throw new Error("缺少目标数据库配置");
  const baseline = await catalogDatabase().transaction(tx => activeBaseline(tx), { accessMode: "read only", isolationLevel: "repeatable read" });
  if (!baseline || baseline.release.status !== "succeeded") throw new Error("目标库缺少已生效的发布版本");
  const release = { releaseId: baseline.release.id, publishedAt: baseline.pkg.generatedAt };
  if (values.status) { console.log(JSON.stringify(release)); return; }
  const { rows, catalogIssues, auditCriteria } = await auditRelease(baseline.pkg, Boolean(values.snapshot));
  console.log(JSON.stringify({ ...release, metrics: values.snapshot ? "发布快照" : "本次 GitHub 查询", entriesChecked: rows.length,
    auditCriteria, catalogIssues, rows: values.all ? rows : rows.filter(r => r.issues.length) }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(err => { console.error(message(err)); process.exitCode = 1; }).finally(closeCatalogDatabase);
