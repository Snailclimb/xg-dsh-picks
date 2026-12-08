import { z } from "zod";
import { isCategoryId } from "../../src/data/category-ids";
import { pluginIntroImageBase } from "../../src/data/plugin-media";

export const instant = z.iso.datetime();
export const day = z.iso.date();
const key = z.string().regex(/^[a-z0-9][a-z0-9-]{0,119}$/);
const repoPart = /^[A-Za-z0-9_.-]+$/;
export const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const repoId = count.positive();
export const npmName = z.string().max(214).regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/);
export const commit = z.string().regex(/^[a-f0-9]{40}$/);
export const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const text = z.string().trim().min(1).max(3000);

export function repoSlug(value: string) {
  try {
    const normalized = value.replace(/^git\+/, "").replace(/^git@github\.com:/i, "https://github.com/");
    const url = new URL(normalized);
    if (!["https:", "git:", "ssh:"].includes(url.protocol) || url.hostname !== "github.com" ||
        (url.username && !(url.protocol === "ssh:" && url.username === "git")) || url.password || url.port || url.search || url.hash) return null;
    const [owner, name, ...rest] = url.pathname.replace(/^\/|\/$/g, "").replace(/\.git$/i, "").split("/");
    if (!owner || !name || rest.length || [owner, name].some((part) => !repoPart.test(part) || part === "." || part === "..")) return null;
    return owner + "/" + name;
  } catch {
    return null;
  }
}

export const repoUrl = z.string().refine((value) => {
  const slug = repoSlug(value);
  return slug !== null && value === "https://github.com/" + slug;
}, "使用规范 GitHub 仓库 URL");

export const relativePath = z.string().max(500).refine((value) =>
  value === "" || value.split("/").every((piece) => piece.length > 0 && piece === piece.trim() &&
    piece !== "." && piece !== ".." && !/[\\?#%\p{C}]/u.test(piece)), "使用不含逃逸片段的仓库相对路径");
const filePath = relativePath.refine(Boolean, "文件路径不能为空");
export const hosts = ["api.github.com", "raw.githubusercontent.com", "registry.npmjs.org", "api.npmjs.org"] as const;
export function allowedUrl(url: URL) {
  return url.protocol === "https:" && !url.username && !url.password && !url.port && !url.hash &&
    hosts.some((host) => host === url.hostname);
}
const sourceUrl = z.url().refine((value) => allowedUrl(new URL(value)), "仅允许采集来源域名");
const documentationUrl = z.url().refine((value) => {
  const url = new URL(value);
  return url.protocol === "https:" && url.hostname === "github.com" &&
    !url.username && !url.password && !url.port && !url.search && !url.hash &&
    /^\/[^/]+\/[^/]+\/blob\/[a-f0-9]{40}\/.+/.test(url.pathname);
}, "作者文档链接必须固定到 GitHub 提交");

export const mapping = z.strictObject({
  repositoryUrl: repoUrl,
  repoId: repoId.nullable(),
  subpath: relativePath,
  files: z.array(filePath).min(1).max(8).refine((paths) => new Set(paths).size === paths.length),
  documentation: filePath.refine((file) => /\.md$/i.test(file)).optional(),
  branch: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)
    .refine((branch) => !["__proto__", "constructor", "prototype"].includes(branch)).optional(),
  npm: z.discriminatedUnion("state", [
    z.strictObject({ state: z.literal("confirmed"), name: npmName, note: text, checkedAt: day }),
    z.strictObject({ state: z.enum(["unknown", "none"]), name: z.null(), note: text, checkedAt: day }),
  ]),
}).refine((value) => (value.documentation || value.files.some((file) => /^readme(?:\.|$)/i.test(file))) &&
  (value.npm.state !== "confirmed" || value.files.includes("package.json")), "映射须核对文档；确认 npm 时也须跟踪 package.json");

export function mappedFiles({ subpath, files, documentation }: z.infer<typeof mapping>) {
  const paths = files.map((file) => [subpath, file].filter(Boolean).join("/"));
  return documentation ? [...new Set([...paths, documentation])] : paths;
}

const editorialFields = {
  id: key,
  name: text,
  author: text,
  summary: text,
  shortDescription: z.string().trim().min(1).max(120).regex(/^[^\r\n\u2028\u2029]+$/, "一句话介绍须写在同一行").optional(),
  introImageUrl: z.string().refine((value) => value.startsWith(pluginIntroImageBase) &&
    /^[a-z0-9][a-z0-9-]{0,119}\.(?:png|jpe?g|webp)$/.test(value.slice(pluginIntroImageBase.length)),
  "使用插件介绍目录中的图片地址").optional(),
  category: z.string().refine(isCategoryId, "分类 ID 需为小写字母、数字或连字符"),
  tags: z.tuple([text, text]),
  aliases: z.array(text).max(30),
  platforms: text,
  cost: text,
  requirements: text,
  limitations: text,
  install: z.strictObject({ command: text, environment: text }).optional(),
  featured: z.string().trim().min(1).max(120).optional(),
  infoSource: text,
  sourceDocUrl: documentationUrl.optional(),
  verification: z.literal("已收录"),
  sourceCheckedAt: day,
  addedAt: day.optional(),
};

/**
 * Editorial copy without pipeline fields. Drafts validate against the same
 * field set; the full record adds the server-maintained candidate, publication
 * and mapping fields.
 */
export const editorialContent = z.strictObject(editorialFields);
export const editorialRecord = editorialContent.extend({
  candidateId: key,
  publicationStatus: z.enum(["draft", "published", "unpublished"]),
  mapping,
}).refine(({ sourceDocUrl, mapping }) => !sourceDocUrl ||
  sourceDocUrl.toLowerCase().startsWith(mapping.repositoryUrl.toLowerCase() + "/blob/"),
"作者文档必须位于已审核的仓库");
export type Editorial = z.infer<typeof editorialRecord>;
/** Editable subset. The permanent ID and workflow fields stay server-owned. */
export const editorialDraftContent = editorialContent.omit({ id: true, verification: true }).partial();
export type EditorialDraftContent = z.infer<typeof editorialDraftContent>;

export const directoryGroups = z.array(z.strictObject({
  id: key,
  name: text,
  kind: z.enum(["suite", "repository"]),
  publicationMode: z.enum(["suite", "independent"]).optional(),
  installationEvidence: text.optional(),
  parentPluginId: key.optional(),
  memberIds: z.array(key).min(1),
  standaloneIds: z.array(key).min(1).optional(),
  sources: z.array(documentationUrl).min(1),
  reason: text,
}));

export const identity = z.strictObject({
  repositoryUrl: repoUrl.nullable(), repoId: repoId.nullable(), subpath: relativePath,
}).refine((item) => item.repositoryUrl || (!item.repoId && !item.subpath), "无仓库时不能指定仓库 ID 或子路径");
export const origin = z.strictObject({
  source: z.enum(["github", "npm", "submission"]),
  sourceUrl: z.url().refine((value) => {
    const url = new URL(value);
    return allowedUrl(url) || repoUrl.safeParse(value).success;
  }),
  query: text.nullable(),
  discoveredAt: instant,
  npmPackage: npmName.nullable(),
});
export const candidate = z.strictObject({
  candidateId: key,
  identity,
  npmPackages: z.array(npmName),
  summary: z.string().max(3000),
  topics: z.array(text).max(100),
  origins: z.array(origin).min(1),
  reviewStatus: z.literal("pending").default("pending"),
});
export type Candidate = z.infer<typeof candidate>;
export type Identity = z.infer<typeof identity>;

export const review = z.strictObject({
  candidateId: key,
  identity,
  status: z.enum(["pending", "approved", "rejected", "needs-info"]),
  reason: z.string().trim().max(3000),
  reviewedAt: day,
  pluginId: key.nullable(),
  npmPackage: npmName.nullable(),
}).refine((item) => item.status === "rejected" || item.reason.length > 0,
  "审核理由不能为空")
  .refine((item) => item.status === "approved" ? !!item.pluginId && !!item.identity.repositoryUrl && !!item.identity.repoId : !item.pluginId,
    "批准须绑定永久插件 ID 和 GitHub 仓库 ID");
export type Review = z.infer<typeof review>;
export const reviews = z.array(review);

export const submission = z.strictObject({
  repositoryUrl: repoUrl,
  subpath: relativePath.default(""),
  npmPackage: npmName.nullable().default(null),
  summary: z.string().trim().max(3000).default(""),
  evidence: z.string().trim().max(3000).default(""),
});

const stateFields = z.object({
  sourceUrl,
  fetchedAt: instant,
  lastSuccessAt: instant.nullable(),
  status: z.enum(["ok", "not-modified", "error"]),
  errorCode: z.string().regex(/^[A-Z0-9_]+$/).nullable(),
  etag: z.string().max(512).optional(),
  lastModified: z.string().max(128).optional(),
  value: z.unknown(),
}).refine((item) =>
  (item.value !== null) === (item.lastSuccessAt !== null) &&
  (item.status === "error") === (item.errorCode !== null) &&
  (item.status === "error" || item.value !== null) &&
  (!item.lastSuccessAt || item.lastSuccessAt <= item.fetchedAt), "采集状态、成功时间和快照不一致");
const state = <T extends z.ZodType>(value: T) => z.intersection(stateFields, z.object({ value: value.nullable() }));

export const repositoryValue = z.strictObject({
  repoId, canonicalRepositoryUrl: repoUrl, owner: text, stars: count, forks: count.optional(), openIssuesAndPullRequests: count.optional(), archived: z.boolean(),
  repositoryPushedAt: instant.nullable(), defaultBranch: text, license: z.string().nullable(),
});
export const repositoryObservation = state(repositoryValue);
export const candidateRepositoryMetrics = z.strictObject({
  repoId, canonicalRepositoryUrl: repoUrl, stars: count, archived: z.boolean(),
  observedAt: instant, repositoryPushedAt: instant.nullable().optional(), license: z.string().nullable().optional(),
});
export type CandidateRepositoryMetrics = z.infer<typeof candidateRepositoryMetrics>;
export const releaseValue = z.strictObject({
  tag: text.nullable(), publishedAt: instant.nullable(), prerelease: z.boolean().nullable(),
});
export const fileValue = z.strictObject({
  path: filePath, commitSha: commit, hash, bytes: count,
  packageName: npmName.nullable(), bundlePath: filePath.nullable(), license: z.string().nullable(),
});
export const npmValue = z.strictObject({
  name: npmName, version: text, publishedAt: instant.nullable(), repositoryUrl: repoUrl,
  directory: relativePath, distTags: z.record(z.string(), text),
  dependencies: z.record(npmName, text), license: z.string().nullable(), gitHead: commit.optional(),
});
const weekCounts = z.strictObject({ current: count, previous: count });
const weeks = weekCounts.optional();
const priorWeeks = z.array(weekCounts.extend({ end: day })).max(3).optional();
export const downloadsValue = z.strictObject({ name: npmName, count, start: day, end: day, weeks, priorWeeks })
  .refine(({ start, end }) => start <= end && (Date.parse(end) - Date.parse(start)) / 86400000 < 30, "下载周期最多 30 个含首尾的统计日");
const headValue = z.strictObject({ sha: commit });

const avatarRecords = z.record(z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/), z.strictObject({
    path: z.string().regex(/^\/author-avatars\/[a-z0-9-]+-[a-f0-9]{12}\.webp$/),
    sourceUrl: z.string().regex(/^https:\/\/github\.com\/[a-z0-9-]+\.png\?size=128$/),
    checkedAt: instant, bytesBase64: z.string().max(100_000),
  }));
export const observationsSchema = z.strictObject({
  schemaVersion: z.literal(1),
  authorAvatars: avatarRecords.optional(),
  candidateAvatars: avatarRecords.optional(),
  repositories: z.record(z.string().regex(/^\d+$/), z.strictObject({
    discovery: candidateRepositoryMetrics.optional(),
    repository: repositoryObservation.optional(),
    head: state(headValue).optional(),
    branchHeads: z.record(z.string(), state(headValue)).optional(),
    release: state(releaseValue).optional(),
  })),
  plugins: z.record(key, z.strictObject({
    identity: z.string(),
    npmName: npmName.nullable(),
    filesVersion: z.string().optional(),
    filesReleaseTag: z.string().optional(),
    npmConflict: z.boolean().optional(),
    downloadsConflict: z.boolean().optional(),
    files: z.record(filePath, state(fileValue)),
    npm: state(npmValue).optional(),
    downloads: state(downloadsValue).optional(),
  })),
});
export type Observations = z.infer<typeof observationsSchema>;

const githubMetrics = z.strictObject({ archived: z.boolean().optional(), stars: count, forks: count.optional(), openIssuesAndPullRequests: count.optional(), pushedAt: instant.nullable(), lastSuccessAt: instant });
export const catalogSchema = z.strictObject({
  schemaVersion: z.literal(1),
  generatedAt: instant,
  plugins: z.array(z.strictObject({
    ...editorialFields,
    repositoryUrl: repoUrl,
    subpath: filePath.optional(),
    metrics: z.strictObject({
      github: githubMetrics.nullable(),
      npm: z.strictObject({
        state: z.enum(["confirmed", "unknown", "none", "conflict"]),
        name: npmName.nullable(),
        version: z.strictObject({ version: text, publishedAt: instant.nullable(), lastSuccessAt: instant }).nullable(),
        downloads: z.strictObject({ count, start: day, end: day, lastSuccessAt: instant, weeks, priorWeeks }).nullable(),
      }).refine(({ state, name, version, downloads }) =>
        state === "confirmed" ? !!name : !version && !downloads && ((state === "conflict") === !!name)),
    }),
  })),
});

export const configSchema = z.strictObject({
  githubApiVersion: day,
  requestBudget: count.min(1).max(300),
  timeBudgetMs: count.min(1000).max(600000),
  timeoutMs: count.min(100).max(15000),
  maxFileBytes: count.min(1).max(1048576),
  pagesPerQuery: count.min(1).max(3),
  pageSize: count.min(1).max(100),
  newCandidates: count.min(1).max(100),
  minRepositoryStars: count.default(50),
  githubQueries: z.array(text).min(1),
  npmQueries: z.array(text).min(1),
});
export type Config = z.infer<typeof configSchema>;

export function identityKey(item: Identity) {
  return (item.repoId === null ? item.repositoryUrl?.toLowerCase() ?? "" : String(item.repoId)) + ":" + item.subpath;
}
