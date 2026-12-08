import { z } from "zod";
import { adminResponse, adminRoute, readAdminUpload, requireStaff } from "@/server/admin/http";
import { uploadLogo } from "@/server/catalog/logos";

const meta = z.strictObject({
  sourceUrl: z.string().max(1000),
  sourceLabel: z.string().max(300),
  basis: z.string().max(1000),
  checkedAt: z.string().max(10),
});

export const POST = adminRoute(async (request: Request) => {
  const identity = await requireStaff(request);
  const upload = await readAdminUpload(request, 512 * 1024);
  const url = new URL(request.url);
  const parsed = meta.parse(Object.fromEntries(url.searchParams));
  const asset = await uploadLogo({ bytes: upload.bytes, contentType: upload.contentType, meta: parsed, actor: identity });
  return adminResponse(asset, 201);
});

export const dynamic = "force-dynamic";
