import { z } from "zod";
import { adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";
import { requireCatalogDb } from "@/server/catalog/http";
import { listGroups } from "@/server/catalog/store";

const filter = z.strictObject({
  q: z.string().max(80).optional(),
  cursor: z.string().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const GET = adminRoute(async (request: Request) => {
  checkAdminRequest(request, false);
    requireCatalogDb();
  const identity = await requireStaff(request);
  return adminResponse({ viewer: { username: identity.username, role: identity.role }, ...(await listGroups(filter.parse(Object.fromEntries(new URL(request.url).searchParams)))) });
});

export const dynamic = "force-dynamic";
