import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { parseArgs } from "node:util";

const day = 86400_000;
const pattern = /^dsh-[0-9T-Z-]+-[a-f0-9]{8}\.dump$/;
const settings = { sslmode: "PGSSLMODE", sslrootcert: "PGSSLROOTCERT", sslcert: "PGSSLCERT", sslkey: "PGSSLKEY" };

function commandEnv() {
  const keys = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "TZ", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG"];
  return Object.fromEntries(keys.filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
}

function connection(value) {
  const url = new URL(value ?? "");
  if (url.protocol !== "postgresql:" || !url.hostname || !url.username || url.hash || !/^\/[\w-]+$/.test(url.pathname)) {
    throw new Error("INVALID_DATABASE_URL");
  }
  const name = url.pathname.slice(1);
  const env = commandEnv();
  Object.assign(env, { PGHOST: url.hostname.replace(/^\[|\]$/g, ""), PGPORT: url.port || "5432",
    PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password), PGDATABASE: name, PGCONNECT_TIMEOUT: "10" });
  for (const [key, val] of url.searchParams) {
    if (!Object.hasOwn(settings, key)) throw new Error("UNSUPPORTED_DATABASE_URL_OPTION");
    env[settings[key]] = val;
  }
  return { name, env };
}

function pg(command, args, env, input = "ignore", output = "ignore") {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: [input, output, "ignore"] });
    let stdout = "";
    child.stdout?.on("data", chunk => { stdout += String(chunk); });
    child.once("error", () => reject(new Error(command + "_UNAVAILABLE")));
    child.once("close", code => code === 0 ? resolve(stdout.trim()) : reject(new Error(command + "_FAILED")));
  });
}

async function archiveHash(path) {
  const hasher = createHash("sha256");
  for await (const chunk of createReadStream(path)) hasher.update(chunk);
  return hasher.digest("hex");
}

async function listArchive(path) {
  const file = await open(path, "r");
  try { await pg("pg_restore", ["--list"], commandEnv(), file.fd); }
  finally { await file.close(); }
}

async function backup(directory, retainDays) {
  const { env } = connection(process.env.DATABASE_URL);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if ((await stat(directory)).mode & 0o077) throw new Error("BACKUP_DIR_REQUIRES_MODE_0700");
  const name = "dsh-" + new Date().toISOString().replace(/[:.]/g, "-") + "-" + randomUUID().slice(0, 8) + ".dump";
  const path = join(directory, name);
  const temporary = path + ".partial";
  const file = await open(temporary, "wx", 0o600);
  try {
    try {
      await pg("pg_dump", ["--no-password", "--format=custom", "--no-owner", "--no-privileges"], env, "ignore", file.fd);
      await file.sync();
    } finally { await file.close(); }
    await listArchive(temporary);
    const sha256 = await archiveHash(temporary);
    await rename(temporary, path);
    console.log(JSON.stringify({ backup: name, sha256, bytes: (await stat(path)).size }));
    // Only remove aged completed archives after a new archive is written successfully.
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !pattern.test(entry.name) || entry.name === name) continue;
      const candidate = join(directory, entry.name);
      if ((await stat(candidate)).mtimeMs < Date.now() - retainDays * day) await rm(candidate);
    }
  } finally { await rm(temporary, { force: true }); }
}

async function check(directory, maxHours) {
  const entries = (await readdir(directory, { withFileTypes: true }))
    .filter(entry => entry.isFile() && pattern.test(entry.name)).map(entry => entry.name).sort();
  const name = entries.at(-1);
  if (!name) throw new Error("NO_COMPLETED_BACKUP");
  const path = join(directory, name);
  const ageHours = (Date.now() - (await stat(path)).mtimeMs) / 3600_000;
  if (ageHours < -1 / 60 || ageHours > maxHours) throw new Error("BACKUP_STALE");
  await listArchive(path);
  console.log(JSON.stringify({ backup: name, ageHours: Number(ageHours.toFixed(2)) }));
}

async function restore(path, confirmedDatabase, sha) {
  const { name, env } = connection(process.env.RESTORE_DATABASE_URL);
  if (!confirmedDatabase || name !== confirmedDatabase || ["postgres", "template0", "template1"].includes(name) ||
      (process.env.DATABASE_URL && connection(process.env.DATABASE_URL).name === name)) throw new Error("CONFIRM_DIFFERENT_EMPTY_DATABASE");
  if (sha && (!/^[a-f0-9]{64}$/.test(sha) || await archiveHash(path) !== sha)) throw new Error("ARCHIVE_CHECKSUM_MISMATCH");
  await listArchive(path);
  const objects = await pg("psql", ["-XAtw", "-v", "ON_ERROR_STOP=1", "-c", `select
    (select count(*) from pg_namespace where nspname !~ '^pg_' and nspname not in ('information_schema', 'public'))
    + (select count(*) from pg_class where relnamespace = 'public'::regnamespace)
    + (select count(*) from pg_proc where pronamespace = 'public'::regnamespace)
    + (select count(*) from pg_type where typnamespace = 'public'::regnamespace)
    + (select count(*) from pg_extension where extname <> 'plpgsql');`], env, "ignore", "pipe");
  if (objects !== "0") throw new Error("RESTORE_TARGET_NOT_EMPTY");
  const file = await open(path, "r");
  try {
    await pg("pg_restore", ["--no-password", "--exit-on-error", "--single-transaction", "--no-owner", "--no-privileges", "--dbname", name], env, file.fd);
  } finally { await file.close(); }
  console.log(JSON.stringify({ restoredDatabase: name }));
}

function positive(value, fallback) {
  const result = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(result) || result < 1 || result > 3650) throw new Error("INVALID_RETENTION_OR_MAX_AGE");
  return result;
}

async function main() {
  const { positionals: [action, ...extra], values } = parseArgs({ allowPositionals: true, options: {
    dir: { type: "string" }, "retain-days": { type: "string" }, "max-hours": { type: "string" },
    file: { type: "string" }, "confirm-db": { type: "string" }, sha256: { type: "string" },
  } });
  if (extra.length) throw new Error("INVALID_ARGUMENTS");
  const directory = values.dir ?? process.env.DSH_BACKUP_DIR;
  if (action === "backup" && directory) return backup(resolve(directory), positive(values["retain-days"] ?? process.env.DSH_BACKUP_RETAIN_DAYS, 14));
  if (action === "check" && directory) return check(resolve(directory), positive(values["max-hours"], 30));
  if (action === "restore" && values.file) return restore(resolve(values.file), values["confirm-db"], values.sha256);
  throw new Error("USAGE: db-archive.mjs backup|check --dir DIR | restore --file FILE --confirm-db NAME [--sha256 HASH]");
}

main().catch(error => {
  const message = error instanceof Error ? error.message : "";
  console.error(/^(?:[A-Z_]+|pg_(?:dump|restore)_[A-Z_]+|psql_[A-Z_]+|USAGE: .+)$/.test(message) ? message : "DB_ARCHIVE_FAILED");
  process.exitCode = 1;
});
