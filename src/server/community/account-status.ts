/**
 * Shared mapping for the session insert guard. The trigger raises
 * `community_account_suspended` (SQLSTATE P0001); Better Auth and the WeChat
 * plugin turn it into the same controlled ACCOUNT_SUSPENDED error.
 */
export function isSuspendedAccountError(error: unknown) {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth++) {
    const candidate = current as { code?: string; message?: string; cause?: unknown };
    if (candidate.code === "P0001" || /community_account_suspended/.test(candidate.message ?? "")) return true;
    current = candidate.cause;
  }
  return false;
}
