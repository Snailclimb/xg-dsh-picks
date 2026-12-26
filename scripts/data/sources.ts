import { createHash } from "node:crypto";
import { z } from "zod";
import {
  commit, count, day, downloadsValue, fileValue, instant, npmName, npmValue,
  relativePath, releaseValue, repositoryValue, repoId, repoSlug, repoUrl, text, type Editorial,
} from "./schema";
import { SourceError } from "./http";

export function githubUrl(...path: (string | number)[]) {
  return new URL(path.map((part) => encodeURIComponent(String(part))).join("/"), "https://api.github.com/");
}

export function npmUrl(name: string) {
  return new URL(encodeURIComponent(npmName.parse(name)), "https://registry.npmjs.org/");
}

export function downloadsUrl(name: string) {
  return new URL("https://api.npmjs.org/downloads/range/last-month/" + encodeURIComponent(npmName.parse(name)));
}

export const downloadBatchSize = 50;

export function downloadsBatchUrl(names: string[]) {
  if (names.length < 2 || names.length > downloadBatchSize || names.some(name => name.startsWith("@"))) {
    throw new SourceError("INVALID_DOWNLOAD_BATCH");
  }
  return new URL("https://api.npmjs.org/downloads/range/last-month/" + names.map(name => npmName.parse(name)).join(","));
}

const rawRepository = z.object({
  id: repoId, html_url: repoUrl, stargazers_count: count, archived: z.boolean(), pushed_at: instant.nullable(),
  forks_count: count.optional(), open_issues_count: count.optional(),
  default_branch: text, owner: z.object({ login: text }), license: z.object({ spdx_id: z.string().nullable() }).nullish(),
});

export function parseRepository(data: unknown) {
  const repo = rawRepository.parse(data);
  return repositoryValue.parse({
    repoId: repo.id, canonicalRepositoryUrl: repo.html_url, owner: repo.owner.login,
    stars: repo.stargazers_count, archived: repo.archived, repositoryPushedAt: repo.pushed_at,
    ...(repo.forks_count !== undefined ? { forks: repo.forks_count } : {}),
    ...(repo.open_issues_count !== undefined ? { openIssuesAndPullRequests: repo.open_issues_count } : {}),
    defaultBranch: repo.default_branch, license: repo.license?.spdx_id ?? null,
  });
}

const rawHead = z.object({ sha: commit });
export const parseHead = (data: unknown) => rawHead.parse(data);

const rawRelease = z.object({ tag_name: text, published_at: instant.nullable(), prerelease: z.boolean(), draft: z.boolean() });
export function parseRelease(data: unknown) {
  const release = rawRelease.parse(data);
  if (release.draft) throw new SourceError("INVALID_RESPONSE");
  return releaseValue.parse({ tag: release.tag_name, publishedAt: release.published_at, prerelease: release.prerelease });
}

/** A 404 from /latest is ambiguous. Verify that every listed release is a draft or prerelease. */
export async function confirmNoStableRelease(list: URL, read: (url: URL) => Promise<unknown>) {
  const size = 10;
  list.searchParams.set("per_page", String(size));
  for (let page = 1; page <= 100; page++) {
    list.searchParams.set("page", String(page));
    const rows = await read(list);
    if (!Array.isArray(rows) || !rows.every(row => row && (row.prerelease === true || row.draft === true))) break;
    if (rows.length < size) return { tag: null, publishedAt: null, prerelease: null };
  }
  throw new SourceError("RELEASE_UNCONFIRMED");
}

export const npmRepository = z.union([
  z.string(),
  z.object({ url: z.string(), directory: relativePath.optional() }),
]);

export function parseNpmRepository(value: unknown) {
  const repository = npmRepository.safeParse(value);
  if (!repository.success) return null;
  const entry = repository.data;
  const slug = repoSlug(typeof entry === "string" ? entry : entry.url);
  if (!slug) return null;
  return { repositoryUrl: "https://github.com/" + slug, directory: typeof entry === "string" ? "" : entry.directory ?? "" };
}

const patchPaths = z.union([text, z.array(text).min(1)]).transform((patch) =>
  (Array.isArray(patch) ? patch : [patch]).map((path) => path.replace(/^\.\//, ""))
).pipe(z.array(relativePath.refine(Boolean)));

const manifest = z.object({
  name: npmName.optional(),
  license: z.string().optional(),
  dsh: z.object({
    bundle: z.object({ patch: patchPaths }).optional(),
  }).optional(),
});

const rawFile = z.object({ type: z.literal("file"), path: relativePath, encoding: z.literal("base64"), content: z.string(), size: count });
export function parseFile(data: unknown, path: string, sha: string, limit: number) {
  const file = rawFile.parse(data);
  if (file.path !== path || file.size > limit) throw new SourceError("INVALID_FILE");
  const base64 = file.content.replace(/\s/g, "");
  const buffer = Buffer.from(base64, "base64");
  if (buffer.length !== file.size || buffer.toString("base64") !== base64) throw new SourceError("INVALID_ENCODING");

  const pkg = path.split("/").at(-1) === "package.json" ? manifest.parse(JSON.parse(buffer.toString("utf8"))) : null;
  const bundlePath = pkg?.dsh?.bundle?.patch[0] ?? null;
  return fileValue.parse({
    path, commitSha: sha, hash: createHash("sha256").update(buffer).digest("hex"), bytes: buffer.length,
    packageName: pkg?.name ?? null, bundlePath, license: pkg?.license ?? null,
  });
}

const rawNpm = z.object({
  name: npmName,
  "dist-tags": z.record(z.string(), text),
  time: z.record(z.string(), z.string()).optional(),
  versions: z.record(z.string(), z.unknown()),
});
const npmVersion = z.object({
  name: npmName, version: text, repository: z.unknown().optional(), license: z.string().optional(),
  gitHead: z.unknown().optional(),
  dependencies: z.record(npmName, text).optional(),
  dsh: z.object({ bundle: z.object({ patch: patchPaths }) }).optional(),
});

type ExpectedNpm = { name: string; repositoryUrls: string[]; directory: string };

function npmRelease(data: unknown, latest: boolean) {
  if (latest) {
    const { name, version } = z.object({ name: npmName, version: text }).parse(data);
    return { data, name, version, distTags: { latest: version }, publishedAt: null };
  }
  const registry = rawNpm.parse(data);
  const version = registry["dist-tags"].latest;
  if (!version || !Object.hasOwn(registry.versions, version)) throw new SourceError("INVALID_RESPONSE");
  return { data: registry.versions[version], name: registry.name, version,
    distTags: registry["dist-tags"], publishedAt: registry.time?.[version] ?? null };
}

function checkedPackage(release: ReturnType<typeof npmRelease>, name: string) {
  const pkg = npmVersion.safeParse(release.data);
  if (!pkg.success || release.name !== name || pkg.data.name !== name) throw new SourceError("NPM_MAPPING_CONFLICT");
  if (pkg.data.version !== release.version) throw new SourceError("INVALID_RESPONSE");
  return pkg.data;
}

type Location = NonNullable<ReturnType<typeof parseNpmRepository>>;
function packageValue(release: ReturnType<typeof npmRelease>, pkg: z.infer<typeof npmVersion>, location: Location) {
  const gitHead = commit.safeParse(pkg.gitHead);
  return npmValue.parse({
    name: pkg.name, version: release.version, publishedAt: release.publishedAt, ...location,
    distTags: release.distTags, dependencies: pkg.dependencies ?? {},
    ...(gitHead.success ? { gitHead: gitHead.data } : {}), license: pkg.license ?? null,
  });
}

function strictPackage(data: unknown, latest: boolean, expected: ExpectedNpm) {
  const release = npmRelease(data, latest);
  const pkg = checkedPackage(release, expected.name);
  const location = parseNpmRepository(pkg.repository);
  if (!pkg.dsh || !location || location.directory !== expected.directory ||
      !expected.repositoryUrls.some(url => url.toLowerCase() === location.repositoryUrl.toLowerCase())) {
    throw new SourceError("NPM_MAPPING_CONFLICT");
  }
  return packageValue(release, pkg, location);
}

export function parseNpm(data: unknown, expected: ExpectedNpm) {
  return strictPackage(data, false, expected);
}

export function parseNpmLatest(data: unknown, expected: ExpectedNpm) {
  return strictPackage(data, true, expected);
}

// Only previously approved mappings can be corroborated against the author's repository.
export async function parseCollectedNpm(data: unknown, latest: boolean, mapping: Editorial["mapping"],
  repositoryUrls: string[], readGithub: (url: URL) => Promise<unknown>) {
  if (mapping.npm.state !== "confirmed" || !mapping.repoId) throw new SourceError("NPM_MAPPING_CONFLICT");
  const release = npmRelease(data, latest);
  const pkg = checkedPackage(release, mapping.npm.name);
  const declared = parseNpmRepository(pkg.repository);
  if (pkg.repository != null && !declared) throw new SourceError("NPM_MAPPING_CONFLICT");
  if (declared && !repositoryUrls.some(url => url.toLowerCase() === declared.repositoryUrl.toLowerCase())) {
    const alias = githubUrl("repos", ...repoSlug(declared.repositoryUrl)!.split("/"));
    const repository = z.object({ id: repoId }).safeParse(await readGithub(alias));
    if (!repository.success || repository.data.id !== mapping.repoId) throw new SourceError("NPM_MAPPING_CONFLICT");
  }
  const directory = declared?.directory || mapping.subpath;
  const location = { repositoryUrl: mapping.repositoryUrl, directory };
  if (declared && declared.directory === mapping.subpath) return packageValue(release, pkg, location);

  // Confirmed CLI packages and official channels may lack a bundle on latest.
  // Only an exact registry location above proves their identity. Admission stays strict.
  if (!pkg.dsh) throw new SourceError("NPM_MAPPING_CONFLICT");

  // An explicitly different directory must itself be an approved package.json path.
  const path = [directory, "package.json"].filter(Boolean).join("/");
  if (!mapping.files.some(file => [mapping.subpath, file].filter(Boolean).join("/") === path)) {
    throw new SourceError("NPM_MAPPING_CONFLICT");
  }
  const url = githubUrl("repositories", mapping.repoId, "contents", ...path.split("/"));
  const ref = pkg.gitHead == null ? (mapping.branch ?? "HEAD") : commit.parse(pkg.gitHead);
  url.searchParams.set("ref", ref);
  let response = await readGithub(url);
  // Some releases reference an unpublished commit. An explicitly declared,
  // approved manifest path can still be verified at the same released version.
  if (response === null && pkg.gitHead && declared?.directory === directory) {
    url.searchParams.set("ref", mapping.branch ?? "HEAD");
    response = await readGithub(url);
  }
  if (response === null) throw new SourceError("NPM_MAPPING_CONFLICT");
  const file = rawFile.parse(response);
  if (file.path !== path) throw new SourceError("NPM_MAPPING_CONFLICT");
  const bytes = Buffer.from(file.content, "base64");
  if (bytes.length !== file.size) throw new SourceError("INVALID_ENCODING");
  const source = z.object({ name: npmName, version: text, dsh: z.object({ bundle: z.object({ patch: patchPaths }) }) })
    .safeParse(JSON.parse(bytes.toString("utf8")));
  if (!source.success || source.data.name !== pkg.name || source.data.version !== pkg.version ||
      JSON.stringify(source.data.dsh.bundle.patch) !== JSON.stringify(pkg.dsh.bundle.patch)) {
    throw new SourceError("NPM_MAPPING_CONFLICT");
  }
  return packageValue(release, pkg, location);
}

const dailyDownloads = z.object({ day, downloads: count });
const rawDownloads = z.object({ package: npmName, downloads: z.array(dailyDownloads).length(30), start: day, end: day });

export function parseDownloads(data: unknown, name: string) {
  const row = rawDownloads.parse(data);
  if (row.package !== name) throw new SourceError("NPM_MAPPING_CONFLICT");
  const days = row.downloads;
  const start = Date.parse(row.start);
  if (days.at(-1)?.day !== row.end || days.some((entry, index) =>
    Date.parse(entry.day) !== start + index * 86_400_000)) throw new SourceError("INVALID_RESPONSE");
  const sum = (records: typeof days) => records.reduce((total, entry) => total + entry.downloads, 0);
  function weekEndingAt(stop: number) {
    return { previous: sum(days.slice(stop - 14, stop - 7)), current: sum(days.slice(stop - 7, stop)) };
  }
  // Adjacent UTC cutoffs keep the previous board available during a staggered refresh.
  const priorWeeks = [1, 2, 3].map(offset => {
    const stop = days.length - offset;
    return { end: days[stop - 1].day, ...weekEndingAt(stop) };
  });
  return downloadsValue.parse({ name, count: sum(days), start: row.start, end: row.end,
    weeks: weekEndingAt(days.length), priorWeeks });
}
