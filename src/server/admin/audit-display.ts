import { z } from "zod";
import { contributionKinds } from "../../lib/contributions";

const role = z.enum(["editor", "admin"]);
const status = z.enum(["active", "suspended", "disabled", "pending_setup"]);
const candidate = z.enum(["pending", "approved", "rejected", "needs-info"]);
const count = z.int().nonnegative();
const pluginId = z.string().max(120).regex(/^[a-z0-9-]+$/);
const sessions = { sessionsRevoked: count };
const transition = { ...sessions, fromStatus: status, toStatus: status };
const login = { source: z.enum(["loopback", "trusted-header"]) };
const nickname = { requestId: z.uuid() };

// The write-time redactor predates several events. Treat even historical values as untrusted.
const allowed = new Map<string, Record<string, z.ZodType>>([
  ["auth.login.success", login], ["auth.login.failure", login], ["auth.reauth.failure", login],
  ["admin.init", { role }], ["staff.create", { role, status }],
  ["staff.reset", transition], ["staff.enable", transition], ["staff.disable", transition],
  ["staff.role", { ...sessions, fromRole: role, toRole: role }],
  ["staff.rescue", { ...transition, fromRole: role, toRole: role, promoted: z.boolean() }],
  ["staff.sessions.revoke", sessions], ["staff.password.change", sessions],
  ["site_user.suspend", transition], ["site_user.resume", transition], ["site_user.sessions.revoke", sessions],
  ["nickname.approve", nickname], ["nickname.reject", nickname],
  ["feedback.accept", { kind: z.enum(contributionKinds), pluginId }],
  ["candidate.review", { from: candidate, to: candidate, decision: candidate, version: count, bulk: z.boolean(), pluginId }],
  ["plugin.draft.ready", { version: count }], ["plugin.unpublish", { version: count }],
  ["plugin.restore", { version: count }], ["plugin.announcement.publish", { pluginId }],
  ["logo.upload", { bytes: count }],
  ["repository_sync.enqueue", { trigger: z.enum(["manual", "retry"]), reused: z.boolean() }],
]);

export const auditFieldLabels: Record<string, string> = {
  role: "角色", fromRole: "原角色", toRole: "新角色", status: "状态", fromStatus: "原状态", toStatus: "新状态",
  sessionsRevoked: "已撤销会话数", source: "登录来源", promoted: "已提升权限", requestId: "申请编号",
  kind: "贡献类别", pluginId: "插件 ID", from: "原状态", to: "新状态", decision: "审核结果",
  version: "版本", bulk: "批量处理", bytes: "文件字节数", trigger: "触发方式", reused: "复用已有任务",
};

export function auditDisplayDetail(action: string, input: unknown) {
  const detail: Record<string, string | number | boolean> = {};
  const fields = allowed.get(action);
  if (!fields || !input || typeof input !== "object" || Array.isArray(input)) return detail;
  for (const [key, schema] of Object.entries(fields)) {
    const { data, success } = schema.safeParse((input as Record<string, unknown>)[key]);
    if (!success) continue;
    if (typeof data === "string") detail[key] = data.slice(0, 120);
    else if (typeof data === "number" || typeof data === "boolean") detail[key] = data;
  }
  return detail;
}
