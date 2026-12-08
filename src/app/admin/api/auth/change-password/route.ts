import { adminRequestSource, adminTrustedSourceHeader } from "@/server/admin/config";
import {
  adminJsonBody,
  adminResponse,
  adminRoute,
  checkAdminRequest,
  clearAdminSessionCookie,
  requireStaff,
} from "@/server/admin/http";
import { changeOwnPassword } from "@/server/admin/staff-admin";

export const POST = adminRoute(async (request: Request) => {
  checkAdminRequest(request, true);
  const identity = await requireStaff(request);
  const raw = await adminJsonBody(request);
  const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const result = await changeOwnPassword({
    ...body,
    source: adminRequestSource(request),
    sourceKind: adminTrustedSourceHeader() ? "trusted-header" : "loopback",
  }, identity);
  const response = adminResponse({ ...result, relogin: true });
  // The old cookie's server session was deleted with every other session.
  clearAdminSessionCookie(response.headers);
  return response;
});

export const dynamic = "force-dynamic";
