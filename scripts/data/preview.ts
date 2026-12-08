import { execFileSync, spawn } from "node:child_process";
import { mkdir, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { isAbsolute, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { projectRoot, readJson, writeJson } from "./storage";

const host = "127.0.0.1";
function nextCli(directory: string) {
  return join(directory, "node_modules", "next", "dist", "bin", "next");
}
const shellPath = process.env.PATH ?? "/usr/bin:/bin";
const buildEnv = { NODE_ENV: "production" as const, PATH: shellPath, NEXT_TELEMETRY_DISABLED: "1", TMPDIR: process.env.TMPDIR ?? "/tmp" };
export const previewState = join(projectRoot, ".cache", "data", "preview");
const version = z.string().regex(/^[a-f0-9]{64}$/).nullable();
const identity = z.object({ pid: z.number().int().min(2), started: z.string(), directory: z.string().refine(isAbsolute) });
const release = z.object({ directory: z.string().refine(isAbsolute), version });
const active = release.and(identity);
const preview = z.object({ active, previous: release.nullable(), publishedAt: z.iso.datetime() });
type Release = z.infer<typeof release>;
type Active = z.infer<typeof active>;
type Preview = z.infer<typeof preview>;

export function git(...args: string[]) {
  return execFileSync("git", args, { cwd: projectRoot, encoding: "utf8" }).trimEnd();
}

export function run(program: string, args: string[], cwd: string, timeoutMs: number, env: Record<string, string | undefined>, collect = false) {
  return new Promise<{ code: number; output: string; stderr: string }>((resolve, reject) => {
    const child = spawn(program, args, { cwd, env: { NODE_ENV: "production", ...env }, detached: true,
      stdio: ["ignore", collect ? "pipe" : "ignore", collect ? "pipe" : "ignore"] });
    let output = "";
    let stderr = "";
    let timedOut = false;
    let force: NodeJS.Timeout | undefined;
    function signalGroup(signal: NodeJS.Signals) {
      if (!child.pid) return;
      try { process.kill(-child.pid, signal); } catch { /* The process has already stopped. */ }
    }
    const deadline = setTimeout(() => {
      timedOut = true;
      signalGroup("SIGTERM");
      force = setTimeout(() => signalGroup("SIGKILL"), 2_000);
    }, timeoutMs);
    child.stdout?.setEncoding("utf8").on("data", chunk => { output = (output + chunk).slice(-24_000); });
    child.stderr?.setEncoding("utf8").on("data", chunk => { stderr = (stderr + chunk).slice(-24_000); });
    child.once("error", reject);
    child.once("close", code => {
      clearTimeout(deadline);
      clearTimeout(force);
      if (timedOut) reject(new Error("PROCESS_TIMEOUT"));
      else resolve({ code: code ?? 1, output, stderr });
    });
  });
}

async function loopbackPort() {
  const server = createServer();
  return new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => {
      const address = server.address();
      server.close(error => error || !address || typeof address === "string" ? reject(error ?? new Error("PORT_UNAVAILABLE")) : resolve(address.port));
    });
  });
}

function processIdentity(pid: number) {
  try {
    const started = execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8" }).trim();
    const processInfo = execFileSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const directory = processInfo.split("\n").find(line => line.startsWith("n"))?.slice(1);
    if (started && directory) return identity.parse({ pid, started, directory });
  } catch { /* Process disappeared. */ }
  return null;
}

function listeners(port: number) {
  try {
    const output = execFileSync("lsof", ["-nP", "-iTCP:" + port, "-sTCP:LISTEN", "-Fp"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return [...new Set(output.split("\n").filter(line => /^p\d+$/.test(line)).map(line => Number(line.slice(1))))];
  } catch (error) {
    if ((error as { status?: number }).status === 1) return [];
    throw new Error("LISTENER_CHECK_FAILED");
  }
}

function sameProcess(expected: Active) {
  const seen = processIdentity(expected.pid);
  return seen?.started === expected.started && seen?.directory === expected.directory;
}

async function health(port: number, expectedVersion: string | null, requireCommunity: boolean) {
  const origin = "http://" + host + ":" + port;
  const request = (path: string) => fetch(origin + path, { signal: AbortSignal.timeout(2500), redirect: "error" });
  for (const path of ["/", "/plugins/featherhunter-dsh-prompt"]) {
    const result = await request(path);
    const html = await result.text();
    if (!result.ok || !html.includes("DSH Picks")) throw new Error("PAGE_HEALTH_FAILED");
  }
  if (requireCommunity) {
    const res = await request("/api/plugins/featherhunter-dsh-prompt/community");
    if (!res.ok || !Array.isArray((await res.json()).comments)) throw new Error("COMMUNITY_HEALTH_FAILED");
  }
  if (expectedVersion) {
    const res = await request("/api/preview-version");
    if (!res.ok || (await res.json()).version !== expectedVersion) throw new Error("DATA_VERSION_MISMATCH");
    const form = await request("/submit");
    if (!form.ok) throw new Error("SUBMIT_PAGE_UNAVAILABLE");
    await form.body?.cancel();
  }
}

async function waitForHealth(port: number, value: string | null, checkCommunity = true) {
  const end = Date.now() + 25_000;
  let lastError = new Error("PREVIEW_START_TIMEOUT");
  while (Date.now() < end) {
    try {
      await health(port, value, checkCommunity);
      return;
    } catch (error) {
      if (error instanceof Error) lastError = error;
      await wait(400);
    }
  }
  throw lastError;
}

async function start(target: Release, port: number, envFile: string | null): Promise<Active> {
  if (listeners(port).length) throw new Error("PREVIEW_PORT_IN_USE");
  const cwd = await realpath(target.directory);
  const argv = [...(envFile ? ["--env-file-if-exists=" + envFile] : []), nextCli(cwd), "start", "-H", host, "-p", String(port)];
  const child = spawn(process.execPath, argv, {
    cwd, env: { ...buildEnv, ...(port !== 3213 ? { BETTER_AUTH_URL: "http://" + host + ":" + port } : {}) }, detached: true, stdio: "ignore",
  });
  const pid = await new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", () => resolve(child.pid!));
  });
  child.unref();
  try {
    const info = processIdentity(pid);
    if (!info || info.directory !== cwd) throw new Error("PREVIEW_IDENTITY_MISMATCH");
    await waitForHealth(port, target.version, true);
    if (!listeners(port).includes(pid)) throw new Error("PREVIEW_IDENTITY_MISMATCH");
    return { version: target.version, ...info };
  } catch (error) {
    child.kill("SIGTERM");
    throw error;
  }
}

async function stop(info: Active, port: number) {
  const pids = listeners(port);
  if (!pids.length && !sameProcess(info)) return;
  if ((pids.length && (pids.length !== 1 || pids[0] !== info.pid)) || !sameProcess(info)) throw new Error("PREVIEW_IDENTITY_MISMATCH");
  process.kill(info.pid, "SIGTERM");
  const end = Date.now() + 5_000;
  while (Date.now() < end && (listeners(port).length || sameProcess(info))) await wait(200);
  if (listeners(port).length || sameProcess(info)) throw new Error("PREVIEW_STOP_TIMEOUT");
}

export async function readPreview() {
  const current = await readJson(join(previewState, "state.json"), null);
  return current ? preview.parse(current) : null;
}

export async function ensurePreview(current: Preview, port: number, stateDirectory = previewState, envFile: string | null = join(projectRoot, ".env.local")) {
  const pids = listeners(port);
  if (pids.length && (pids.length !== 1 || pids[0] !== current.active.pid || !sameProcess(current.active))) {
    throw new Error("PREVIEW_IDENTITY_MISMATCH");
  }
  if (pids.length) {
    try {
      await health(port, current.active.version, true);
      return false;
    } catch {
      await stop(current.active, port);
    }
  } else if (sameProcess(current.active)) {
    try {
      await waitForHealth(port, current.active.version);
      return false;
    } catch {
      await stop(current.active, port);
    }
  }
  const active = await start(current.active, port, envFile);
  try {
    await writeJson(join(stateDirectory, "state.json"), { ...current, active });
  } catch (error) {
    await stop(active, port);
    throw error;
  }
  return true;
}

export async function adoptPreview(pid: number, directory: string, port: number) {
  if (await readPreview()) throw new Error("PREVIEW_ALREADY_MANAGED");
  const pids = listeners(port);
  const info = processIdentity(pid);
  if (!info || info.directory !== await realpath(directory) || pids.length !== 1 || pids[0] !== pid) throw new Error("PREVIEW_IDENTITY_MISMATCH");
  await health(port, null, true);
  const record: Preview = { active: { ...info, version: null }, previous: null, publishedAt: new Date().toISOString() };
  await writeJson(join(previewState, "state.json"), record);
}

export async function publishPreview(candidate: Release, port: number, current: Preview | null, stateDirectory = previewState,
  envFile: string | null = join(projectRoot, ".env.local")) {
  const testPort = await loopbackPort();
  const tested = await start(candidate, testPort, envFile);
  await stop(tested, testPort);
  if (current) await stop(current.active, port);
  else if (listeners(port).length) throw new Error("PREVIEW_NOT_MANAGED");
  let published: Active | undefined;
  try {
    published = await start(candidate, port, envFile);
    const previous = current && { directory: current.active.directory, version: current.active.version };
    const record: Preview = { active: published, previous, publishedAt: new Date().toISOString() };
    await writeJson(join(stateDirectory, "state.json"), record);
    return record;
  } catch (error) {
    if (published) await stop(published, port);
    if (current) {
      try {
        const restored = await start(current.active, port, envFile);
        await writeJson(join(stateDirectory, "state.json"), { ...current, active: restored });
      } catch { throw new Error("PREVIEW_ROLLBACK_FAILED"); }
      throw new Error("PREVIEW_RESTORED");
    }
    throw error;
  }
}

export async function buildPreview(directory: string, stateDirectory = previewState) {
  const build = await run(process.execPath, [nextCli(directory), "build"], directory, 180_000, buildEnv, true);
  if (build.code !== 0) {
    // Build inputs contain no environment file or credentials.
    await writeFile(join(stateDirectory, "last-build.log"), build.output, { mode: 0o600 });
    throw new Error("BUILD_FAILED");
  }
}

export async function pruneBuilds(keep: string[]) {
  const builds = join(previewState, "builds");
  await mkdir(builds, { recursive: true });
  for (const file of await readdir(builds, { withFileTypes: true })) {
    const directory = join(builds, file.name);
    if (file.isDirectory() && /^build-[a-z0-9-]+$/.test(file.name) && !keep.includes(await realpath(directory))) {
      await rm(directory, { recursive: true });
    }
  }
}
