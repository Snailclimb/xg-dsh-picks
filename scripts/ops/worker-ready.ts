import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";

export async function recordWorkerReady() {
  const path = process.env.DSH_WORKER_READY_FILE;
  if (!path) return;
  const invocationId = process.env.INVOCATION_ID;
  if (!invocationId) throw new Error("WORKER_INVOCATION_ID_MISSING");
  const release = (await readFile("RELEASE_ID", "utf8")).trim();
  const tmp = path + "." + randomUUID();
  try {
    await writeFile(tmp, JSON.stringify({ release, invocationId, pid: process.pid }), { mode: 0o600, flag: "wx" });
    await rename(tmp, path);
  } finally { await rm(tmp, { force: true }); }
}
