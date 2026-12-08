import { eq } from "drizzle-orm";
import { recordAudit } from "@/server/admin/audit";
import { adminOrigin } from "@/server/admin/config";
import { adminAuth, readAdminSession } from "@/server/admin/auth";
import { adminDatabase } from "@/server/admin/db";
import { AdminError, adminResponse, adminRoute, checkAdminRequest, clearAdminSessionCookie } from "@/server/admin/http";
import { adminSession } from "@/server/admin/schema";

export const POST = adminRoute(async (request: Request) => {
  checkAdminRequest(request, true);
  const identity = await readAdminSession(request);
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  headers.set("content-type", "application/json");

  let setCookies: string[] = [];
  const auth = adminAuth();
  if (auth) {
    try {
      const signOut = await auth.handler(new Request(new URL("/admin/api/auth/sign-out", adminOrigin()!), {
        method: "POST",
        headers,
        body: "{}",
      }));
      setCookies = signOut.headers.getSetCookie();
    } catch {
      // The explicit delete below is authoritative; a failed handler must not
      // turn into a reported success.
      setCookies = [];
    }
  }

  if (identity) {
    await adminDatabase().delete(adminSession).where(eq(adminSession.id, identity.sessionId));
    const remaining = await adminDatabase().select({ id: adminSession.id }).from(adminSession)
      .where(eq(adminSession.id, identity.sessionId)).limit(1);
    if (remaining[0]) throw new AdminError(503, "UNAVAILABLE");
    await recordAudit({
      actor: { type: identity.role, id: identity.id, name: identity.username },
      action: "auth.logout",
      targetType: "admin_user",
      targetId: identity.id,
      result: "success",
      detail: { username: identity.username },
    });
  }

  const result = adminResponse({ ok: true });
  for (const cookie of setCookies) result.headers.append("Set-Cookie", cookie);
  if (setCookies.length === 0) clearAdminSessionCookie(result.headers);
  return result;
});
