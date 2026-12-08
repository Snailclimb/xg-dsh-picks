import { z } from "zod";
import { adminRequestSource, adminTrustedSourceHeader } from "@/server/admin/config";
import {
  adminJsonBody,
  adminResponse,
  adminRoute,
  checkAdminRequest,
  requireAdmin,
} from "@/server/admin/http";
import { createStaffAccount, decodeStaffCursor, listStaff } from "@/server/admin/staff-admin";

const filter = z.strictObject({
  q: z.string().max(80).optional(),
  role: z.enum(["admin", "editor"]).optional(),
  status: z.enum(["pending_setup", "active", "disabled"]).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const GET = adminRoute(async (request: Request) => {
  checkAdminRequest(request, false);
  await requireAdmin(request);
  const input = filter.parse(Object.fromEntries(new URL(request.url).searchParams));
  const cursor = decodeStaffCursor(input.cursor ?? null);
  if (input.cursor && !cursor) return adminResponse({ error: "VALIDATION_FAILED" }, 422);
  return adminResponse(await listStaff({ ...input, cursor }));
});

function withSource(body: unknown, request: Request) {
  const input = body && typeof body === "object" && !Array.isArray(body)
    ? body as Record<string, unknown> : {};
  return {
    ...input,
    source: adminRequestSource(request),
    sourceKind: adminTrustedSourceHeader() ? "trusted-header" : "loopback",
  };
}

export const POST = adminRoute(async (request: Request) => {
  checkAdminRequest(request, true);
  const identity = await requireAdmin(request);
  const body = withSource(await adminJsonBody(request), request);
  return adminResponse(await createStaffAccount(body, identity, request.headers.get("idempotency-key")), 201);
});

export const dynamic = "force-dynamic";
