import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export const projectRoot = resolve(__dirname, "../..");

export function isMissing(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

export async function readJson(path: string): Promise<unknown>;
export async function readJson<T>(path: string, fallback: T): Promise<unknown>;
export async function readJson(path: string, ...fallback: unknown[]) {
  let content: string;
  try {
    if ((await stat(path)).size > 32 * 1024 * 1024) throw new Error("JSON_TOO_LARGE");
    content = await readFile(path, "utf8");
  } catch (error) {
    if (fallback.length && isMissing(error)) return fallback[0];
    throw error;
  }
  return JSON.parse(content);
}

export async function writeJson(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true });
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
    await rename(temp, path);
  } finally {
    await unlink(temp).catch((error) => { if (!isMissing(error)) throw error; });
  }
}

export class BusyLock extends Error {}

export async function withLock<T>(path: string, run: () => Promise<T>) {
  await mkdir(dirname(path), { recursive: true });
  const claim = path + "." + randomUUID();
  const message = "已有数据任务或无法确认归属的锁，请核对 " + path;
  // A complete owner record is visible from the moment the lock exists. The
  // separate recovery claim serializes stale-lock checks between contenders.
  await writeFile(claim, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), { flag: "wx", mode: 0o600 });
  try {
    try {
      await link(claim, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const recovery = path + ".recovery";
      await link(claim, recovery).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "EEXIST") throw new BusyLock(message);
        throw error;
      });
      try {
        try {
          await link(claim, path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          const owner = await readFile(path, "utf8").then(value => {
            try { return JSON.parse(value) ?? {}; } catch { return {}; }
          }, error => { if (isMissing(error)) return null; throw error; }) as { pid?: number; startedAt?: string } | null;
          if (owner && typeof owner.pid === "number" && Number.isInteger(owner.pid) && owner.pid > 1 &&
              typeof owner.startedAt === "string" && Number.isFinite(Date.parse(owner.startedAt))) {
            let stopped = false;
            try { process.kill(owner.pid, 0); }
            catch (error) { stopped = (error as NodeJS.ErrnoException).code === "ESRCH"; }
            if (!stopped) throw new BusyLock(message);
            await unlink(path);
          } else if (owner !== null) throw new BusyLock(message);
          try { await link(claim, path); }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new BusyLock(message);
            throw error;
          }
        }
      } finally {
        await unlink(recovery);
      }
    }
    try {
      return await run();
    } finally {
      await unlink(path);
    }
  } finally {
    await unlink(claim);
  }
}

export async function saveReport(dir: string, runId: string, report: unknown) {
  await writeJson(join(dir, runId + ".json"), report);
  const runs = (await readdir(dir)).filter((file) => /^run-[a-z0-9-]+\.json$/i.test(file)).sort().reverse();
  for (const file of runs.slice(30)) await unlink(join(dir, file));
}
