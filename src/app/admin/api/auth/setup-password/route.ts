import { adminRequestSource } from "@/server/admin/config";
import {
  AdminError,
  adminJsonBody,
  adminResponse,
  adminRoute,
  checkAdminRequest,
} from "@/server/admin/http";
import { consumeSensitiveAttempt, releaseLoginAttempt } from "@/server/admin/rate-limit";
import { consumeSetupToken } from "@/server/admin/setup";

/**
 * Public one-time setup endpoint. The token is accepted only in the JSON POST
 * body, never in the URL. Failures consume the setup budget; a success
 * releases only its own reservation. No session is created.
 */
export const POST = adminRoute(async (request: Request) => {
  checkAdminRequest(request, true);
  if (new URL(request.url).search) throw new AdminError(400, "INVALID_INPUT");
  const source = adminRequestSource(request);
  const reservation = await consumeSensitiveAttempt("setup", "setup", source);
  if (reservation.retryAfter) throw new AdminError(429, "RATE_LIMITED", reservation.retryAfter);
  const result = await consumeSetupToken(await adminJsonBody(request, 4096));
  await releaseLoginAttempt(reservation.keys).catch(() => undefined);
  return adminResponse(result);
});

export const dynamic = "force-dynamic";
