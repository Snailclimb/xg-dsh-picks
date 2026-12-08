import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import { dataVersion } from "../../src/server/preview-version";
import { buildPreview, ensurePreview, publishPreview } from "./preview";
import { collectionResult } from "./scheduled-result";
import { BusyLock, readJson, withLock } from "./storage";

test("scheduled results distinguish healthy no-change and partial collection", () => {
  assert.equal(collectionResult("a", "a", {}), "unchanged");
  assert.equal(collectionResult("a", "b", { npm: { failed: 0, deferred: 0 } }), "changed");
  assert.equal(collectionResult("a", "a", { github: { failed: 1, deferred: 0 } }), "partial");
  assert.equal(collectionResult("a", "b", { github: { failed: 0, deferred: 1 } }), "partial");
});

test("published preview versions cover catalog, groups and identity icons", () => {
  const plugin = { id: "p", category: "development" };
  const icons = [{ id: "p", icon: "code" }];
  const same = dataVersion([plugin], [], icons);
  assert.equal(same, dataVersion([plugin], [], icons));
  assert.notEqual(same, dataVersion([{ ...plugin, name: "changed" }], [], icons));
  assert.notEqual(same, dataVersion([plugin], [{ id: "g" }], icons));
  assert.notEqual(same, dataVersion([plugin], [], [{ id: "p", icon: "bug" }]));
});

test("locking skips contention, preserves malformed owners, and reclaims a departed PID", async () => {
  const dir = await mkdtemp(join(tmpdir(), "dsh-data-lock-"));
  const lock = join(dir, "test.lock");
  try {
    await withLock(lock, async () => {
      await assert.rejects(withLock(lock, async () => {}), BusyLock);
    });
    await writeFile(lock, "{");
    await assert.rejects(withLock(lock, async () => {}), BusyLock);
    await rm(lock);
    const gone = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    await new Promise<void>((resolve, reject) => {
      gone.once("exit", () => resolve());
      gone.once("error", reject);
    });
    await writeFile(lock, JSON.stringify({ pid: gone.pid, startedAt: new Date().toISOString() }));
    assert.ok(await withLock(lock, async () => true));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function freePort() {
  const server = createServer();
  return new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      server.close(() => resolve(port));
    });
  });
}

test("isolated preview keeps the current process after failed build, recovers a stopped process, and rolls back a failed switch", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "dsh-preview-test-")));
  const port = await freePort();
  assert.notEqual(port, 3213);
  const addresses = new Set([base("a"), base("b"), base("c")]);
  const cleanup = new Set<number>();
  function base(name: string) { return join(dir, name); }
  const release = (name: string) => ({ directory: base(name), version: name.repeat(64) });
  async function fixture(name: string) {
    const entry = join(base(name), "node_modules/next/dist/bin/next");
    await mkdir(dirname(entry), { recursive: true });
    await writeFile(entry, `
      const http = require("node:http");
      const port = +process.argv.at(-1);
      if (process.argv[2] === "build") { console.log("synthetic compile failure"); process.exit(1); }
      if (${JSON.stringify(name)} === "c" && port === ${port}) process.exit(1);
      http.createServer((req, res) => {
        if (req.url === "/api/preview-version") return res.end(JSON.stringify({version:${JSON.stringify(name.repeat(64))}}));
        if (req.url.endsWith("/community")) return res.end(JSON.stringify({comments:[]}));
        res.end("DSH Picks");
      }).listen(port, "127.0.0.1");
    `);
  }
  async function version() {
    return (await (await fetch("http://127.0.0.1:" + port + "/api/preview-version")).json()).version;
  }
  try {
    for (const name of ["a", "b", "c"]) await fixture(name);
    const first = await publishPreview(release("a"), port, null, dir, null);
    cleanup.add(first.active.pid);
    assert.equal(await ensurePreview(first, port, dir, null), false);
    await assert.rejects(buildPreview(base("b"), dir), /BUILD_FAILED/);
    assert.equal(await version(), release("a").version);

    process.kill(first.active.pid, "SIGTERM");
    for (let i = 0; i < 20; i++) {
      if (!(await fetch("http://127.0.0.1:" + port).catch(() => null))) break;
      await wait(100);
    }
    assert.equal(await ensurePreview(first, port, dir, null), true);
    const restored = await readJson(join(dir, "state.json")) as typeof first;
    cleanup.add(restored.active.pid);
    assert.notEqual(restored.active.pid, first.active.pid);
    assert.equal(await version(), first.active.version);

    const next = await publishPreview(release("b"), port, restored, dir, null);
    cleanup.add(next.active.pid);
    assert.equal(await version(), next.active.version);
    assert.equal(next.previous?.version, first.active.version);
    await assert.rejects(publishPreview(release("c"), port, next, dir, null), /PREVIEW_RESTORED/);
    const rollback = await readJson(join(dir, "state.json")) as typeof next;
    cleanup.add(rollback.active.pid);
    assert.equal(await version(), next.active.version);
    await assert.rejects(ensurePreview(first, port, dir, null), /PREVIEW_IDENTITY_MISMATCH/);
    assert.equal(await version(), next.active.version);
  } finally {
    for (const pid of cleanup) {
      try {
        const { execFileSync } = await import("node:child_process");
        const cwd = execFileSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { encoding: "utf8" });
        if (cwd.split("\n").some(line => line.startsWith("n") && addresses.has(line.slice(1)))) process.kill(pid, "SIGTERM");
      } catch { /* The test process is already gone. */ }
    }
    await rm(dir, { recursive: true, force: true });
  }
});
