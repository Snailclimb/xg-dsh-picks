import { z } from "zod";
import { adminResponse, adminRoute, checkAdminRequest, requireAdmin } from "@/server/admin/http";
import { decodeSiteUserCursor, listSiteUsers } from "@/server/admin/site-users";

const filter = z.strictObject({
  q: z.string().max(80).optional(),
  status: z.enum(["active", "suspended"]).optional(),
  method: z.enum(["github", "wechat", "none"]).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const GET = adminRoute(async (request: Request) => {
  checkAdminRequest(request, false);
  await requireAdmin(request);
  const input = filter.parse(Object.fromEntries(new URL(request.url).searchParams));
  const cursor = decodeSiteUserCursor(input.cursor ?? null);
  if (input.cursor && !cursor) return adminResponse({ error: "VALIDATION_FAILED" }, 422);
  return adminResponse(await listSiteUsers({ ...input, cursor }));
});

export const dynamic = "force-dynamic";
