import { toCandidateCardPage } from "@/lib/candidate-pages";
import { z } from "zod";
import { adminJsonBody, adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";
import { requireCatalogDb } from "@/server/catalog/http";
import { createCandidate } from "@/server/catalog/candidates";
import { candidateStatuses, listCandidates } from "@/server/catalog/store";

const filter = z.strictObject({
  view: z.literal("cards").optional(),
  q: z.string().max(80).optional(),
  status: z.enum(["pending", "approved", "needs-info", "rejected"]).optional(),
  cursor: z.string().max(300).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const GET = adminRoute(async (request: Request) => {
  checkAdminRequest(request, false);
  requireCatalogDb();
  const identity = await requireStaff(request);
  const url = new URL(request.url);
  const { view, ...input } = filter.parse(Object.fromEntries(url.searchParams));
  const page = await listCandidates({ ...input, includeCandidateAvatars: view === "cards" });
  if (view === "cards") return adminResponse(toCandidateCardPage(page));
  return adminResponse({ viewer: { username: identity.username, role: identity.role }, statuses: candidateStatuses, ...page });
});

export const POST = adminRoute(async (request: Request) => {
  checkAdminRequest(request, true);
  requireCatalogDb();
  const identity = await requireStaff(request);
  const result = await createCandidate(await adminJsonBody(request, 64_000), identity, request.headers.get("idempotency-key"));
  return adminResponse(result, result.duplicate ? 200 : 201);
});

export const dynamic = "force-dynamic";
