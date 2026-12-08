import { z } from "zod";
import { adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";
import { requireCatalogDb } from "@/server/catalog/http";
import { listPlugins } from "@/server/catalog/store";

import { pluginCardPage } from "@/server/catalog/plugin-card-page";
import { baselineOptionPage } from "@/server/catalog/baseline-options";

const filter = z.strictObject({
  q: z.string().max(80).optional(),
  status: z.enum(["published", "draft", "unpublished"]).optional(),
  cursor: z.string().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const GET = adminRoute(async (request: Request) => {
  checkAdminRequest(request, false);
  requireCatalogDb();
  const identity = await requireStaff(request);
  const params = Object.fromEntries(new URL(request.url).searchParams);
  if (params.view === "cards") {
    const input = z.strictObject({ view: z.literal("cards"), q: z.string().max(80).default(""),
      sort: z.enum(["recommended","newest","stars","npm"]).default("recommended"),
      status: z.enum(["all","published","draft","unpublished"]).default("published"), cursor: z.string().min(1).max(400).optional() }).parse(params);
    return adminResponse(await pluginCardPage(input, input.cursor ?? null));
  }
  if (params.view === "baseline-published") {
    const input = filter.pick({ q: true, cursor: true, limit: true }).extend({ view: z.literal("baseline-published") }).parse(params);
    return adminResponse(await baselineOptionPage(input.q ?? "", input.cursor ?? "", input.limit ?? 24));
  }
  const input = filter.parse(params);
  return adminResponse({ viewer: { username: identity.username, role: identity.role }, ...(await listPlugins(input)) });
});

export const dynamic = "force-dynamic";
