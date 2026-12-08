import { z } from "zod";
import { adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";
import { requireCatalogDb } from "@/server/catalog/http";
import { listReleaseHistory, listReleases } from "@/server/catalog/store";

const filter = z.strictObject({ view: z.literal("history").optional(), limit: z.coerce.number().int().min(1).max(100).optional() });

export const GET = adminRoute(async (request: Request) => {
  checkAdminRequest(request, false);
  requireCatalogDb();
  await requireStaff(request);
  const { view, limit } = filter.parse(Object.fromEntries(new URL(request.url).searchParams));
  return adminResponse({ items: view === "history" ? await listReleaseHistory(limit) : await listReleases(limit) });
});

export const dynamic = "force-dynamic";
