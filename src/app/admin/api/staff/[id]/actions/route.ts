import { z } from "zod";
import { adminRequestSource, adminTrustedSourceHeader } from "@/server/admin/config";
import {
  AdminError,
  adminJsonBody,
  adminResponse,
  adminRoute,
  checkAdminRequest,
  requireAdmin,
} from "@/server/admin/http";
import {
  changeStaffRole,
  resetStaffPassword,
  revokeStaffSessions,
  setStaffStatus,
} from "@/server/admin/staff-admin";

export const POST = adminRoute(async (request: Request, context: { params: Promise<{ id: string }> }) => {
  checkAdminRequest(request, true);
  const identity = await requireAdmin(request);
  const id = z.uuid().parse((await context.params).id);
  const raw = await adminJsonBody(request);
  const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const key = request.headers.get("idempotency-key");
  const source = adminRequestSource(request);
  const sourceKind = adminTrustedSourceHeader() ? "trusted-header" : "loopback";
  const action = String(body.action ?? "");

  if (action === "reset") {
    return adminResponse(await resetStaffPassword(id, { ...body, source, sourceKind }, identity, key));
  }
  if (action === "role") {
    return adminResponse(await changeStaffRole(id, body, identity, key));
  }
  if (action === "disable" || action === "enable") {
    return adminResponse(await setStaffStatus(id, {
      ...body,
      status: action === "disable" ? "disabled" : "active",
    }, identity, key));
  }
  if (action === "revoke-sessions") {
    return adminResponse(await revokeStaffSessions(id, body, identity, key));
  }
  throw new AdminError(422, "VALIDATION_FAILED");
});

export const dynamic = "force-dynamic";
