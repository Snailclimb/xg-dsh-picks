import { execFileSync, spawn } from "node:child_process";
import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { isAbsolute, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";

export const host = "127.0.0.1";

export function nextCli(directory: string) {
  return join(directory, "node_modules", "next", "dist", "bin", "next");
}

const identity = z.object({ pid: z.number().int().min(2), started: z.string(), directory: z.string().refine(isAbsolute) });
const active = identity.extend({
  releaseId: z.string(),
  sourceCommit: z.string().regex(/^[a-f0-9]{40}$/),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
});
const release = z.object({
  releaseId: z.string(),
  directory: z.string().refine(isAbsolute),
  sourceCommit: z.string(),
  fingerprint: z.string(),
});
const stateSchema = z.object({
  host: z.string().default(host),
  port: z.number().int().min(1).max(65535).nullable().default(null),
  buildRoot: z.string().nullable().default(null),
  active: active.nullable(),
  previous: release.nullable(),
  updatedAt: z.iso.datetime(),
  intent: z.object({ releaseId: z.string(), action: z.string(), startedAt: z.string() }).nullable().optional(),
});

export type BuildState = z.infer<typeof stateSchema>;
export type ActiveState = z.infer<typeof active>;

export function stateFile(stateRoot: string) {
  return join(stateRoot, "state.json");
}

export async function readState(stateRoot: string): Promise<BuildState> {
  try {
    return stateSchema.parse(JSON.parse(await readFile(stateFile(stateRoot), "utf8")));
  } catch {
    return { host, port: null, buildRoot: null, active: null, previous: null, updatedAt: new Date().toISOString(), intent: null };
  }
}

export async function writeState(stateRoot: string, value: BuildState) {
  await mkdir(stateRoot, { recursive: true, mode: 0o700 });
  const temp = stateFile(stateRoot) + "." + randomUUID() + ".tmp";
  await writeFile(temp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  await rename(temp, stateFile(stateRoot));
}

export async function readReleaseIdentity(directory: string) {
  const parsed = z.object({
    releaseId: z.string(),
    sourceCommit: z.string().regex(/^[a-f0-9]{40}$/),
    dataFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    generatedAt: z.string(),
  }).parse(JSON.parse(await readFile(join(directory, "src/data/generated/release.json"), "utf8")));
  return parsed;
}

export function loopbackPort() {
  const server = createServer();
  return new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => {
      const address = server.address();
      server.close((error) => error || !address || typeof address === "string"
        ? reject(error ?? new Error("PORT_UNAVAILABLE")) : resolve(address.port));
    });
  });
}

export function listeners(port: number) {
  try {
    const output = execFileSync("lsof", ["-nP", "-iTCP:" + port, "-sTCP:LISTEN", "-Fp"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    });
    return [...new Set(output.split("\n").filter((line) => /^p\d+$/.test(line)).map((line) => Number(line.slice(1))))];
  } catch (error) {
    if ((error as { status?: number }).status === 1) return [];
    throw new Error("LISTENER_CHECK_FAILED");
  }
}

export function processIdentity(pid: number) {
  try {
    const started = execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8" }).trim();
    const info = execFileSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    });
    const directory = info.split("\n").find((line) => line.startsWith("n"))?.slice(1);
    if (started && directory) return identity.parse({ pid, started, directory });
  } catch {
    // Process disappeared.
  }
  return null;
}

export function sameProcess(expected: { pid: number; started: string; directory: string }) {
  const seen = processIdentity(expected.pid);
  return seen?.started === expected.started && seen?.directory === expected.directory;
}

export async function startBuild(input: {
  directory: string;
  port: number;
  env: Record<string, string | undefined>;
}) {
  if (listeners(input.port).length) throw new Error("PORT_IN_USE");
  const cwd = await realpath(input.directory);
  const argv = [nextCli(cwd), "start", "-H", host, "-p", String(input.port)];
  const child = spawn(process.execPath, argv, {
    cwd,
    env: {
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      TMPDIR: process.env.TMPDIR ?? "/tmp",
      BETTER_AUTH_URL: "http://" + host + ":" + input.port,
      ...input.env,
    },
    detached: true,
    stdio: "ignore",
  });
  const pid = await new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", () => resolve(child.pid!));
  });
  child.unref();
  return { pid, started: processIdentity(pid)?.started ?? "", directory: cwd };
}

export async function stopBuild(info: { pid: number; started: string; directory: string }, port: number) {
  const pids = listeners(port);
  if (!pids.length && !sameProcess(info)) return;
  if ((pids.length && (pids.length !== 1 || pids[0] !== info.pid)) || !sameProcess(info)) {
    throw new Error("PROCESS_IDENTITY_MISMATCH");
  }
  process.kill(info.pid, "SIGTERM");
  const end = Date.now() + 5_000;
  while (Date.now() < end && (listeners(port).length || sameProcess(info))) await wait(200);
  if (listeners(port).length || sameProcess(info)) throw new Error("STOP_TIMEOUT");
}

async function get(origin: string, path: string, redirect: "error" | "manual" = "error") {
  const result = await fetch(origin + path, { signal: AbortSignal.timeout(3_000), redirect });
  return { status: result.status, headers: result.headers, text: await result.text() };
}

async function getPluginPage(origin: string, id: string) {
  const response = await get(origin, "/plugins/" + id, "manual");
  if (response.status !== 308) return response;
  const location = response.headers.get("location");
  const target = location ? new URL(location, origin) : null;
  // Historical suite members are intentionally redirected to their own discussion on a published suite.
  if (!target || target.origin !== origin || !/^\/plugins\/[a-z0-9-]+$/.test(target.pathname) ||
      target.search !== "?component=" + encodeURIComponent(id) || target.hash) {
    throw new Error("UNEXPECTED_PLUGIN_REDIRECT:" + id);
  }
  return get(origin, target.pathname + target.search);
}

export type HealthExpectation = {
  fingerprint: string;
  releaseId: string;
  sourceCommit: string;
  publishedIds: string[];
  unpublishedIds: string[];
  groupChecks: { name: string; memberId: string }[];
  assets: { path: string; sha256: string; contentType: string }[];
};

async function getBytes(origin: string, path: string) {
  const result = await fetch(origin + path, { signal: AbortSignal.timeout(3_000), redirect: "error" });
  return { status: result.status, contentType: result.headers.get("content-type") ?? "", bytes: Buffer.from(await result.arrayBuffer()) };
}

export async function health(port: number, expected: HealthExpectation) {
  const origin = "http://" + host + ":" + port;
  const home = await get(origin, "/");
  if (home.status !== 200 || !home.text.includes('id="main-content"') || !home.text.includes('id="plugins"')) {
    throw new Error("HOME_HEALTH_FAILED");
  }
  const version = await get(origin, "/api/preview-version");
  if (version.status !== 200) throw new Error("DATA_VERSION_UNAVAILABLE");
  const versionBody = JSON.parse(version.text) as { version?: unknown };
  if (versionBody.version !== expected.fingerprint) throw new Error("DATA_VERSION_MISMATCH");
  const release = await get(origin, "/api/release-identity");
  if (release.status !== 200) throw new Error("RELEASE_IDENTITY_UNAVAILABLE");
  const releaseBody = JSON.parse(release.text) as { releaseId?: unknown; sourceCommit?: unknown; dataFingerprint?: unknown };
  if (releaseBody.releaseId !== expected.releaseId) throw new Error("RELEASE_ID_MISMATCH");
  if (releaseBody.sourceCommit !== expected.sourceCommit) throw new Error("SOURCE_SHA_MISMATCH");
  if (releaseBody.dataFingerprint !== expected.fingerprint) throw new Error("RELEASE_FINGERPRINT_MISMATCH");

  for (const id of expected.unpublishedIds) {
    const detail = await get(origin, "/plugins/" + id);
    if (detail.status !== 404) throw new Error("UNPUBLISHED_ROUTE_STILL_READABLE:" + id);
  }
  for (const id of expected.publishedIds) {
    const detail = await getPluginPage(origin, id);
    if (detail.status !== 200 || !detail.text.includes("插件介绍")) throw new Error("DETAIL_HEALTH_FAILED:" + id);
    const community = await get(origin, "/api/plugins/" + id + "/community");
    if (community.status !== 200) throw new Error("COMMUNITY_HEALTH_FAILED:" + id);
    const body = JSON.parse(community.text) as { comments?: unknown };
    if (!Array.isArray(body.comments)) throw new Error("COMMUNITY_HEALTH_FAILED:" + id);
  }
  for (const group of expected.groupChecks) {
    const detail = await getPluginPage(origin, group.memberId);
    if (detail.status !== 200 || !detail.text.includes(group.name)) throw new Error("GROUP_HEALTH_FAILED:" + group.name);
  }
  for (const asset of expected.assets) {
    const image = await getBytes(origin, asset.path);
    if (image.status !== 200) throw new Error("ASSET_HEALTH_FAILED:" + asset.path);
    if (image.contentType.split(";")[0].trim().toLowerCase() !== asset.contentType) throw new Error("ASSET_MIME_MISMATCH:" + asset.path);
    const sha = createHash("sha256").update(image.bytes).digest("hex");
    if (sha !== asset.sha256) throw new Error("ASSET_HASH_MISMATCH:" + asset.path);
  }
  if (expected.publishedIds.length === 0) {
    const fallback = await get(origin, "/submit");
    if (fallback.status !== 200) throw new Error("SUBMIT_PAGE_UNAVAILABLE");
  }
}

export async function waitForHealth(port: number, expected: HealthExpectation, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs;
  let last: Error = new Error("HEALTH_TIMEOUT");
  while (Date.now() < end) {
    try {
      await health(port, expected);
      return;
    } catch (error) {
      last = error instanceof Error ? error : new Error("HEALTH_FAILED");
      await wait(400);
    }
  }
  throw last;
}

export async function ensureFreshDirectory(directory: string) {
  await rm(directory, { recursive: true, force: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  await mkdir(directory, { recursive: true });
}

export async function pruneBuilds(root: string, keep: string[]) {
  await mkdir(root, { recursive: true });
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = join(root, entry.name);
    if (keep.includes(await realpath(directory).catch(() => directory))) continue;
    const info = await stat(directory).catch(() => null);
    if (info && Date.now() - info.mtimeMs > 7 * 24 * 3600_000) await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}
