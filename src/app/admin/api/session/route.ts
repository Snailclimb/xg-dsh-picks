import { adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";

export const GET = adminRoute(async (request: Request) => {
  checkAdminRequest(request, false);
  const headers = new Headers();
  const identity = await requireStaff(request, headers);
  return adminResponse({
    authenticated: true,
    user: { id: identity.id, username: identity.username, name: identity.name, role: identity.role },
    expiresAt: identity.sessionExpiresAt.toISOString(),
    absoluteExpiresAt: identity.absoluteExpiresAt.toISOString(),
    idleExpiresAt: identity.idleExpiresAt.toISOString(),
  }, 200, headers);
});

export const dynamic = "force-dynamic";
