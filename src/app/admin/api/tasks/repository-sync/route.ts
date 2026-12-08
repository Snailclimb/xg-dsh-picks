import { z } from "zod";
import { adminRequestSource } from "@/server/admin/config";
import { adminJsonBody, adminResponse, adminRoute, AdminError, checkAdminRequest, requireAdmin, requireStaff } from "@/server/admin/http";
import { consumeSensitiveAttempt } from "@/server/admin/rate-limit";
import { requireCatalogDb } from "@/server/catalog/http";
import { requireIdempotencyKey } from "@/server/catalog/idempotency";
import { enqueueFromAdmin, isRunId, repositoryTaskOverview, validRunStatus } from "@/server/repository-sync/runs";
import { startWorkerFromAdmin } from "@/server/repository-sync/service";

const input = z.union([z.strictObject({ action: z.literal("start-worker") }), z.strictObject({ retryOf: z.string().refine(isRunId).optional() })]);

export const GET = adminRoute(async (request: Request) => {
  checkAdminRequest(request, false);
  const identity = await requireStaff(request);
  requireCatalogDb();
  const params = new URL(request.url).searchParams;
  const overview = await repositoryTaskOverview(identity.role, validRunStatus(params.get("status") ?? undefined), params.get("cursor") ?? undefined);
  if (overview.availability !== "ready") throw new AdminError(503, "UNAVAILABLE");
  return adminResponse(overview);
});

export const POST = adminRoute(async (request: Request) => {
  checkAdminRequest(request, true);
  const identity = await requireAdmin(request);
  requireCatalogDb();
  const key = requireIdempotencyKey(request.headers.get("idempotency-key"));
  const command = input.parse(await adminJsonBody(request, 256));
  const limit = await consumeSensitiveAttempt("repository-sync", identity.id, adminRequestSource(request));
  if (limit.retryAfter) throw new AdminError(429, "RATE_LIMITED", limit.retryAfter);
  if ("action" in command) {
    const { result, replay } = await startWorkerFromAdmin(identity, key);
    return adminResponse({ ...result, replay });
  }
  const { result, replay } = await enqueueFromAdmin(identity, key, command.retryOf ?? null);
  return adminResponse({ ...result, replay }, result.reused || replay ? 200 : 202);
});
