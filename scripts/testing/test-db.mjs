import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { hostname } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import pg from "pg";

const root = fileURLToPath(new URL("../../", import.meta.url));
const composeProject = "mark-dsh-picks-test";
const name = "mark-dsh-picks-test-runner-postgres";
const label = "io.dshnav.test-db";
const pgdata = "/var/lib/postgresql/data";
const defaultDatabase = "dsh_picks_test";
const suites = {
  ADMIN_TEST_DATABASE_URL: "dsh_admin_test",
  STAGE3_TEST_DATABASE_URL: "dsh_stage3_test",
  CATALOG_TEST_DATABASE_URL: "dsh_catalog_test",
  CATALOG_ADMISSION_TEST_DATABASE_URL: "dsh_catalog_admission_test",
  CATALOG_DAILY_TEST_DATABASE_URL: "dsh_catalog_daily_test",
  PUBLIC_METRICS_TEST_DATABASE_URL: "dsh_public_metrics_test",
  REPOSITORY_TEST_DATABASE_URL: "dsh_scheduler_test",
};

const exec = promisify(execFile);
const children = [];
const abort = new AbortController();
const secret = () => randomBytes(24).toString("hex");

async function docker(args, env = process.env, timeout = 30_000) {
  const { stdout } = await exec("docker", args, { cwd: root, env, timeout });
  return stdout.trim();
}

async function containerId() {
  return docker(["container", "ls", "-a", "--no-trunc", "--filter", `name=^/${name}$`, "--format", "{{.ID}}"]);
}

async function inspect(id) {
  // Keep PostgreSQL credentials out of inspection output.
  const format = '{"name":{{json .Name}},"labels":{{json .Config.Labels}},"mounts":{{json .Mounts}},'
    + '"tmpfs":{{json .HostConfig.Tmpfs}},"autoRemove":{{json .HostConfig.AutoRemove}},'
    + '"state":{{json .State}},"ports":{{json .NetworkSettings.Ports}}}';
  return JSON.parse(await docker(["container", "inspect", "--format", format, id]));
}

function assertOwned(info, runId) {
  const labels = info.labels ?? {};
  if (info.name !== `/${name}` || labels["com.docker.compose.project"] !== composeProject ||
      labels["com.docker.compose.service"] !== "postgres" || labels[`${label}.host`] !== hostname() ||
      !/^[0-9a-f]{48}$/.test(labels[`${label}.run`] ?? "") ||
      (runId && labels[`${label}.run`] !== runId)) {
    throw new Error("容器归属和本机测试库标记不匹配，保留原容器。");
  }
}

function auditStorage(info) {
  const mounts = info.mounts ?? [];
  const memory = Object.keys(info.tmpfs ?? {});
  const persistent = mounts.filter(mount => mount.Type !== "tmpfs");
  console.log(`检查 ${info.name.slice(1)}，状态 ${info.state.Status}，AutoRemove=${info.autoRemove}`);
  for (const mount of persistent) {
    console.log(`  ${mount.Type} ${mount.Name || mount.Source} → ${mount.Destination}`);
  }
  console.log(`  tmpfs ${memory.join(", ") || "无"}`);
  if (info.autoRemove !== false || persistent.length || memory.length !== 1 || memory[0] !== pgdata ||
      mounts.some(mount => mount.Destination !== pgdata)) {
    throw new Error("容器存储配置与预期不同，容器和挂载已保留。");
  }
  console.log("  计划删除的 Docker 数据卷为 0 个。");
}

function signalProcess(pid, signal) {
  try {
    process.kill(pid, signal);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

async function remove(id, runId) {
  const info = await inspect(id);
  assertOwned(info, runId);
  auditStorage(info);
  if (!runId) {
    const pid = Number(info.labels[`${label}.pid`]);
    if (!Number.isSafeInteger(pid) || pid < 2 || signalProcess(pid, 0)) {
      throw new Error("启动进程仍在运行或 PID 无法确认，请先结束原验收。");
    }
  }
  if (info.state.Running) await docker(["container", "stop", "--time", "5", id]);
  await docker(["container", "rm", id]);
  console.log("测试容器已移除，tmpfs 内的测试数据已释放。");
}

function runChild(command, args, env) {
  const child = spawn(command, args, {
    cwd: root, env, detached: true, stdio: ["ignore", "inherit", "inherit"],
  });
  if (child.pid) children.push(child.pid);
  const done = new Promise(resolve => {
    child.once("exit", (code, signal) => resolve(code ?? (signal === "SIGINT" ? 130 : 143)));
    child.once("error", error => {
      console.error(`无法启动 ${command}：${error.message}`);
      resolve(1);
    });
  });
  return { child, done };
}

async function stopGroups(pids) {
  const groups = pids.map(pid => -pid);
  for (const group of groups) {
    signalProcess(group, "SIGTERM");
  }
  for (let attempt = 0; attempt < 30; attempt++) {
    if (!groups.some(group => signalProcess(group, 0))) return;
    await delay(100);
  }
  for (const group of groups) {
    signalProcess(group, "SIGKILL");
  }
}

async function waitFor(getValue, message, timeout = 35_000) {
  const deadline = Date.now() + timeout;
  do {
    abort.signal.throwIfAborted();
    const value = await getValue();
    if (value) return value;
    await delay(250, undefined, { signal: abort.signal });
  } while (Date.now() < deadline);
  throw new Error(message);
}

async function checkPreviewPort(port) {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => server.close(resolve));
  });
}

async function run(command, preview) {
  const port = Number(process.env.DSH_TEST_PREVIEW_PORT ?? 3214);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 3213) {
    throw new Error("DSH_TEST_PREVIEW_PORT 必须是 1024–65535 之间的端口，且不能是 3213。");
  }
  if (preview) await checkPreviewPort(port);

  const runId = secret();
  const password = secret();
  const origin = `http://127.0.0.1:${port}`;
  const existing = await containerId();
  if (existing) await remove(existing);
  abort.signal.throwIfAborted();

  try {
    const id = await docker([
      "compose", "--env-file", "/dev/null", "--project-name", composeProject, "-f", "compose.test.yaml",
      "run", "--detach", "--no-deps", "--no-TTY", "--service-ports", "--name", name,
      "--label", `${label}.host=${hostname()}`, "--label", `${label}.pid=${process.pid}`,
      "--label", `${label}.run=${runId}`, "postgres", "postgres", "-c", `cluster_name=${runId}`,
    ], { ...process.env, DSH_TEST_POSTGRES_PORT: "0", DSH_TEST_POSTGRES_PASSWORD: password }, 180_000);
    const initial = await inspect(id);
    assertOwned(initial, runId);
    auditStorage(initial);
    const info = await waitFor(async () => {
      const current = await inspect(id);
      if (!current.state.Running || current.state.Health?.Status === "unhealthy") {
        throw new Error("隔离 PostgreSQL 启动失败。");
      }
      return current.state.Health?.Status === "healthy" && current;
    }, "隔离 PostgreSQL 未在规定时间内就绪。");
    const ports = info.ports?.["5432/tcp"];
    const binding = ports?.[0];
    if (ports?.length !== 1 || binding.HostIp !== "127.0.0.1" ||
        !/^[0-9]+$/.test(binding.HostPort) || Number(binding.HostPort) < 1024 || binding.HostPort === "55432") {
      throw new Error("隔离 PostgreSQL 的端口映射不安全。");
    }
    const url = database => `postgresql://${defaultDatabase}:${password}@127.0.0.1:${binding.HostPort}/${database}`;
    const client = new pg.Client({ connectionString: url(defaultDatabase), connectionTimeoutMillis: 3000 });
    try {
      await client.connect();
      const { rows: [identity] } = await client.query("select current_database() as db, current_setting('cluster_name') as cluster");
      if (identity.db !== defaultDatabase || identity.cluster !== runId) throw new Error("连接的 PostgreSQL 并非本次启动的测试实例。");
      for (const database of Object.values(suites)) await client.query(`CREATE DATABASE "${database}"`);
    } finally {
      await client.end();
    }
    const env = {
      ...process.env,
      DATABASE_URL: url(defaultDatabase),
      ...Object.fromEntries(Object.entries(suites).map(([key, database]) => [key, url(database)])),
      DSH_TEST_DB_MANAGED: "1",
      ADMIN_TEST_ALLOW_RESET: "1",
      STAGE3_TEST_ALLOW_RESET: "1",
      CATALOG_TEST_ALLOW: "1",
      PORT: String(port),
      BETTER_AUTH_SECRET: secret(),
      ADMIN_AUTH_SECRET: secret(),
      BETTER_AUTH_URL: origin,
      ADMIN_AUTH_URL: origin,
      ADMIN_PREVIEW_ORIGIN: origin,
      ADMIN_ACCEPTANCE_ORIGIN: origin,
      CATALOG_EDIT_MODE: process.env.CATALOG_EDIT_MODE ?? "file",
      PUBLIC_CATALOG_MODE: process.env.PUBLIC_CATALOG_MODE ?? "file",
      PUBLIC_REPOSITORY_METRICS_ENABLED: process.env.PUBLIC_REPOSITORY_METRICS_ENABLED === "1" ? "1" : "0",
      PUBLIC_INDEXING_ENABLED: "0",
      REPOSITORY_SCHEDULER_ENABLED: process.env.REPOSITORY_SCHEDULER_ENABLED ?? "0",
      GITHUB_CLIENT_ID: process.env.GITHUB_CLIENT_ID ?? "",
      GITHUB_CLIENT_SECRET: process.env.GITHUB_CLIENT_SECRET ?? "",
      WECHAT_LOGIN_ENABLED: process.env.WECHAT_LOGIN_ENABLED ?? "0",
    };
    abort.signal.throwIfAborted();
    console.log(`隔离 PostgreSQL 已就绪，监听 127.0.0.1:${binding.HostPort}。`);
    const migration = await waitForChild(runChild(process.execPath, ["--import", "tsx", "scripts/community/migrate.ts"], env));
    await stopGroups(children.splice(0));
    if (migration !== 0) return migration;
    abort.signal.throwIfAborted();

    let web;
    if (preview) {
      web = runChild(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], env);
      await waitFor(async () => {
        if (web.child.exitCode !== null || web.child.signalCode || !web.child.pid) {
          throw new Error("测试预览启动失败，请检查端口和生产构建。");
        }
        try {
          // Database-mode fixtures install the first release after the preview starts.
          const health = env.PUBLIC_CATALOG_MODE === "db" ? new URL("/admin/login", origin) : origin;
          const response = await fetch(health, { redirect: "manual", signal: AbortSignal.timeout(1500) });
          await response.body?.cancel();
          return response.ok;
        } catch {
          return false;
        }
      }, "测试预览未在规定时间内就绪。");
      console.log(`验收预览 ${origin}`);
    }
    abort.signal.throwIfAborted();
    if (!command.length) return await waitForChild(web);
    const task = waitForChild(runChild(command[0], command.slice(1), env));
    if (!web) return await task;
    const result = await Promise.race([task, web.done.then(() => null)]);
    if (result !== null) return result;
    console.error("验收期间测试预览已退出。");
    return 1;
  } finally {
    try {
      await stopGroups(children.reverse());
    } finally {
      const id = await containerId();
      if (id && (await inspect(id)).labels?.[`${label}.run`] === runId) await remove(id, runId);
    }
  }
}

let endOnSignal;
const interrupted = new Promise(resolve => { endOnSignal = resolve; });
function waitForChild(process) {
  return Promise.race([process.done, interrupted]);
}

async function main(args) {
  if (args[0] === "--status" || args[0] === "--cleanup") {
    if (args.length !== 1) throw new Error("请单独使用 --status 或 --cleanup。");
    const id = await containerId();
    if (!id) return void console.log("没有本入口管理的测试容器。");
    if (args[0] === "--cleanup") return await remove(id);
    const info = await inspect(id);
    assertOwned(info);
    auditStorage(info);
    return;
  }
  const preview = args[0] === "--preview";
  if (preview) args = args.slice(1);
  if (args[0] === "--") args = args.slice(1);
  if (!preview && !args.length) {
    console.log("用法：npm run test:db -- <命令> | --preview [-- <命令>] | --status | --cleanup");
    return;
  }
  return await run(args, preview);
}

for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
  process.on(signal, () => {
    if (abort.signal.aborted) return;
    process.exitCode = code;
    abort.abort();
    endOnSignal(code);
  });
}

try {
  const code = await main(process.argv.slice(2));
  process.exitCode ??= code ?? 0;
} catch (error) {
  if (error.name !== "AbortError") {
    console.error(error.stderr?.trim() || error.message);
    process.exitCode ||= 1;
  }
}
