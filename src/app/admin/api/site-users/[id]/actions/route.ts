import { z } from "zod";
import { adminJsonBody, adminResponse, adminRoute, checkAdminRequest, requireAdmin } from "@/server/admin/http";
import { actOnSiteUser } from "@/server/admin/site-users";

export const POST = adminRoute(async (request: Request, context: { params: Promise<{ id: string }> }) => {
  checkAdminRequest(request, true);
  const identity = await requireAdmin(request);
  const id = z.uuid().parse((await context.params).id);
  return adminResponse(await actOnSiteUser(
    id,
    await adminJsonBody(request),
    identity,
    request.headers.get("idempotency-key"),
  ));
});

export const dynamic = "force-dynamic";
