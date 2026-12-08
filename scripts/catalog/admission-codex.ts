import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

export async function runCatalogCodex(dir: string, prompt: string, args: string[], operation: string, timeout = 180_000) {
  const env = Object.fromEntries(["PATH", "HOME", "CODEX_HOME", "OPENAI_API_KEY", "TMPDIR", "LANG",
    "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"].filter(k => process.env[k]).map(k => [k, process.env[k]]));
  const job = exec("codex", ["exec", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check",
    "--sandbox", "read-only", "--disable", "shell_tool", "--disable", "unified_exec", "--disable", "apps",
    "--disable", "plugins", "--disable", "multi_agent", "--disable", "hooks", "-c", 'web_search="disabled"',
    ...args, "--", "-"], { cwd: dir, env: { ...env, NODE_ENV: process.env.NODE_ENV || "production" }, timeout, maxBuffer: 8 * 1024 * 1024 });
  job.child.stdin?.on("error", () => undefined);
  job.child.stdin?.end(prompt);
  try { return (await job).stdout; }
  catch { throw new Error(operation + "失败，请检查本机 Codex 登录、相关权限和限额"); }
}
