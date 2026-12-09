export class RequestError extends Error {
  constructor(readonly status: number, readonly code: string, readonly retryAfter: number) {
    super(code);
  }
}

export async function communityRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const result = await fetch(url, { cache: "no-store", ...init });
  const value = await result.json().catch(() => null);
  if (!result.ok || value === null) {
    throw new RequestError(result.status, value?.error ?? value?.code ?? "", Number(result.headers.get("Retry-After")) || 0);
  }
  return value as T;
}

export function mutation(method: string, input?: object, key?: string): RequestInit {
  if (!input) return { method };
  return {
    method,
    headers: { "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) },
    body: JSON.stringify(input),
  };
}

export function messageFor(error: unknown) {
  if (error instanceof RequestError) {
    if (error.code === "WECHAT_CHALLENGE_GONE") return "口令已失效，请重新获取。";
    if (error.code === "WECHAT_LOGIN_CODE_INVALID") return "验证码不正确或已失效，请输入公众号最新回复的 6 位数字。";
    if (error.code === "WECHAT_CONFIRMATION_INVALID") return "确认码不正确，请核对公众号回复。";
    if (error.code === "RECENT_SIGN_IN_REQUIRED") return "请退出后用原登录方式重新登录，再发起绑定。";
    if (error.code === "ACCOUNT_SUSPENDED") return "该账号已停用，请联系管理员。";
    if (error.code === "IDENTITY_ALREADY_LINKED") return "此登录方式已绑定。请用原登录方式访问对应账号。";
    if (error.status === 401) return "登录已过期，请重新登录后重试。";
    if (error.code === "CROSS_ORIGIN") return "请在配置的本地地址打开页面后重试。";
    if (error.status === 403) return "当前账户无法执行这项操作。";
    if (error.status === 404) return "这条内容已不可用。";
    if (error.code === "ACCOUNT_CHANGED") return "登录账号已变化，请重试。";
    if (error.code === "AUTH_TRANSITION_BUSY") return "这个浏览器还有一次登录或退出正在处理，请稍后重试。";
    if (error.code === "REPLY_TARGET_UNAVAILABLE") return "这条评论已不可用。";
    if (error.code === "EDIT_CONFLICT") return "评论已经更新。请刷新评论后重新编辑。";
    if (error.code === "SUBMISSION_CONFLICT") return "上次提交的内容已变化，请检查列表后重试。";
    if (error.status === 429) {
      return error.retryAfter
        ? `操作过于频繁，请在约 ${error.retryAfter >= 60 ? Math.ceil(error.retryAfter / 60) + " 分钟" : error.retryAfter + " 秒"}后重试。`
        : "操作过于频繁，请稍后重试。";
    }
  }
  return "操作未完成，请稍后重试。";
}
