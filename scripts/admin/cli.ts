import { parseArgs } from "node:util";
import { adminConfigured, adminDatabaseUrl, adminOrigin, adminSecret, normalizeAdminUsername } from "../../src/server/admin/config";
import { closeAdminDatabase } from "../../src/server/admin/db";
import { createStaff, initializeFirstAdmin, type StaffRole } from "../../src/server/admin/staff";
import { rescueStaffPassword } from "../../src/server/admin/staff-admin";

function fail(message: string, code = 1): never {
  console.error(message);
  process.exit(code);
}

async function hidden(prompt: string) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    fail("需要交互终端。请在宿主机终端运行此命令，不要通过管道传入密码。", 2);
  }
  return new Promise<string>((resolve, reject) => {
    let value = "";
    const finish = (error?: Error) => {
      process.stdin.off("data", onData);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write("\n");
      if (error) reject(error); else resolve(value);
    };
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === "\u0003") return finish(new Error("已取消"));
        if (char === "\r" || char === "\n") return finish();
        if (char === "\u007f" || char === "\b") {
          value = value.slice(0, -1);
          continue;
        }
        if (char >= " ") value += char;
      }
    };
    // Raw mode and the listener are installed before the prompt is written,
    // so characters typed immediately after the cue are never echoed.
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", onData);
    process.stdout.write(prompt);
  });
}

async function ask(prompt: string) {
  process.stdout.write(prompt);
  process.stdin.resume();
  process.stdin.setEncoding("utf8");
  return new Promise<string>((resolve) => {
    const onData = (chunk: string) => {
      process.stdin.off("data", onData);
      process.stdin.pause();
      resolve(chunk.replace(/[\r\n]+$/, ""));
    };
    process.stdin.on("data", onData);
  });
}

async function passwordTwice() {
  const first = await hidden("密码（输入不回显，至少 12 位）：");
  const second = await hidden("再次输入密码：");
  if (first !== second) fail("两次密码不一致，未做修改。", 2);
  if (first.length < 12 || first.length > 128) fail("密码长度需为 12 到 128 位，未做修改。", 2);
  return first;
}

function checkConfiguration() {
  if (!adminOrigin()) fail("后台来源配置无效，请检查 ADMIN_AUTH_URL 与公网后台访问配置。", 3);
  if (!adminSecret()) fail("ADMIN_AUTH_SECRET 未配置或长度不足 32 位，未做修改。", 3);
  if (!adminDatabaseUrl()) fail("DATABASE_URL 未配置，未做修改。", 3);
  if (!adminConfigured()) fail("后台配置不完整，未做修改。", 3);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      role: { type: "string" },
      username: { type: "string" },
      name: { type: "string" },
      reason: { type: "string" },
    },
  });
  const command = positionals[0];
  if (command !== "init" && command !== "create-staff" && command !== "rescue") {
    fail("用法：npm run admin:init | npm run admin:staff -- --role editor | npm run admin:rescue -- --username <账号> [--role admin] [--reason <原因>]", 2);
  }
  checkConfiguration();

  const actorName = process.env.USER?.slice(0, 80) || "local-cli";
  if (command === "rescue") {
    const username = normalizeAdminUsername(values.username ?? await ask("要救援的后台账号用户名："));
    if (values.role !== undefined && values.role !== "admin" && values.role !== "editor") {
      fail("--role 只能是 admin 或 editor。", 2);
    }
    const password = await passwordTwice();
    const result = await rescueStaffPassword({
      username,
      password,
      ...(values.role ? { role: values.role } : {}),
      ...(values.reason ? { reason: values.reason } : {}),
      actorName,
    });
    if (!result.ok) {
      if (result.code === "NOT_FOUND") fail("账号不存在，未做修改。", 4);
      fail("用户名或密码不合法，未做修改。", 2);
    }
    console.log(`已救援 ${result.username}：角色 ${result.role}，状态 active，旧会话和未用设置凭证已撤销。`);
    if (result.promoted) console.log("当前没有其他启用的管理员，该账号已提升为管理员。");
    return;
  }
  if (command === "init") {
    const username = normalizeAdminUsername(values.username ?? await ask("管理员用户名："));
    const displayName = (values.name ?? await ask("显示名称：")).trim();
    const password = await passwordTwice();
    const result = await initializeFirstAdmin({ username, displayName, password, role: "admin", actorName });
    if (!result.ok) {
      if (result.code === "ALREADY_INITIALIZED") {
        console.log("后台已有账号，初始化未做修改。需要额外账号时使用本机 CLI 创建。");
        return;
      }
      fail(result.code === "INVALID_INPUT" ? "用户名或显示名称不合法，未做修改。" : "初始化未完成。", 2);
    }
    console.log(`首位管理员已创建：${result.username}`);
    return;
  }

  const roleValue = values.role ?? "editor";
  const role = roleValue === "admin" ? "admin" : roleValue === "editor" ? "editor" : null;
  if (!role) fail("--role 只能是 admin 或 editor。", 2);
  const username = normalizeAdminUsername(values.username ?? await ask("后台账号用户名："));
  const displayName = (values.name ?? await ask("显示名称：")).trim();
  const password = await passwordTwice();
  const result = await createStaff({ username, displayName, password, role: role as StaffRole, actorName });
  if (!result.ok) {
    if (result.code === "ADMIN_REQUIRED") fail("尚未初始化管理员，请先运行 npm run admin:init。", 4);
    if (result.code === "USERNAME_TAKEN") fail("用户名已存在，未做修改。", 4);
    fail("账号未创建，请检查用户名、显示名称和密码。", 2);
  }
  console.log(`后台账号已创建：${result.username}（${result.role}）`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "命令未完成。");
  process.exitCode = 1;
}).finally(async () => {
  await closeAdminDatabase().catch(() => undefined);
});
