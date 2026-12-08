export class AdminApiError extends Error {
  constructor(readonly status: number, readonly code: string, readonly detail?: unknown) {
    super(code);
  }
}

export async function adminApi<T>(method: string, path: string, body?: unknown, idempotent: boolean | string = false, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (idempotent) headers["Idempotency-Key"] = typeof idempotent === "string" ? idempotent : crypto.randomUUID();
  const response = await fetch(path, {
    method,
    signal,
    credentials: "same-origin",
    cache: "no-store",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => null) as { error?: string; detail?: unknown } | null;
  if (!response.ok) throw new AdminApiError(response.status, data?.error ?? "REQUEST_FAILED", data?.detail);
  return data as T;
}

export function errorText(error: unknown) {
  if (error instanceof AdminApiError) {
    if (error.code === "VALIDATION_FAILED") return "资料校验未通过，请检查下方提示。";
    if (error.code === "REVISION_FROZEN") return "草稿已冻结，请等待发布完成或失败后再编辑。";
    if (error.code === "REVISION_CONFLICT") return "草稿已在别处更新，请刷新后重试。";
    if (error.code === "BASELINE_CHANGED") return "目录刚刚更新，请刷新后重试。";
    if (error.code === "RELEASE_BUSY") return "目录正在更新，请稍后重试。";
    if (error.code === "RELEASE_DATA_INVALID") return "目录校验失败，草稿已解冻，请重新检查后发布。";
    if (error.code === "RELEASE_NOT_FROZEN") return "此审阅包已失效，请重新冻结所选草稿。";
    if (error.code === "CATALOG_IDENTITY_ERASED") return "此插件已永久删除。";
    if (error.code === "NOT_RELEASED") return "该插件当前未在前台发布。";
    if (error.code === "QUICK_PUBLISH_UNAVAILABLE") return "当前目录未启用数据库发布。";
    if (error.code === "IDEMPOTENCY_CONFLICT") return "同一幂等键提交了不同内容。";
    if (error.code === "ACTIVE_DRAFT") return "该插件已有活动草稿，请选择继续编辑，不要覆盖。";
    if (error.code === "BASELINE_REQUIRED") return "尚未建立受管基线，请先运行 catalog:release baseline。";
    if (error.code === "CATALOG_DB_REQUIRED") return "后台未启用数据库编辑模式。";
    if (error.code === "REAUTH_REQUIRED") return "请填写当前账号密码完成本次操作。";
    if (error.code === "REAUTH_FAILED") return "当前账号密码不正确，操作未执行。";
    if (error.code === "RATE_LIMITED") return "尝试次数过多，请稍后重试。";
    if (error.code === "LAST_ADMIN") return "这是最后一个启用的管理员，操作已阻止。请先添加或启用其他管理员。";
    if (error.code === "SETUP_TOKEN_INVALID") return "设置凭证无效、已过期或已使用。";
    if (error.code === "ACCOUNT_UNAVAILABLE") return "账号当前不可用。";
    if (error.code === "USERNAME_TAKEN") return "用户名已存在。";
    if (error.code === "REASON_REQUIRED") return "请填写操作理由。";
    if (error.code === "INVALID_TRANSITION") return "候选状态已变化，请刷新后重试。";
    if (error.code === "NOT_FOUND") return "未找到目标记录，请刷新后重试。";
    if (error.code === "PASSWORD_UNCHANGED") return "新密码不能与当前密码相同。";
    if (error.code === "INVALID_IDEMPOTENCY_KEY") return "请求缺少有效的幂等键，请刷新后重试。";
    if (error.code === "AUTH_REQUIRED") return "会话已失效，请重新登录。";
    return error.code;
  }
  return error instanceof Error ? error.message : "请求失败";
}

export function lines(value: string) {
  return value.split("\n").map((line) => line.trim()).filter(Boolean);
}
