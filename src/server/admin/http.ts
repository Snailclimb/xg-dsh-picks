import { z } from "zod";
import { adminClientAllowed, adminOrigin, adminSecureCookies, adminSessionCookieName } from "./config";
import { readAdminSession, type AdminIdentity } from "./auth";

const jsonLimit = 16_384;

export class AdminError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly retryAfter?: number,
    readonly detail?: unknown,
  ) {
    super(code);
  }
}

export const adminNoStore = "private, no-store, max-age=0";

export function adminHeaders(extra?: HeadersInit) {
  const headers = new Headers(extra);
  headers.set("Cache-Control", adminNoStore);
  headers.set("Pragma", "no-cache");
  headers.set("Expires", "0");
  headers.set("X-Robots-Tag", "noindex, nofollow");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  headers.set("Vary", "Cookie");
  return headers;
}

export function adminResponse(data: unknown, status = 200, extra?: HeadersInit) {
  return Response.json(data, { status, headers: adminHeaders(extra) });
}

export function adminFailure(error: unknown) {
  if (error instanceof AdminError) {
    const result = adminResponse(error.detail === undefined ? { error: error.code } : { error: error.code, detail: error.detail }, error.status);
    if (error.retryAfter) result.headers.set("Retry-After", String(error.retryAfter));
    return result;
  }
  if (error instanceof z.ZodError) return adminResponse({ error: "VALIDATION_FAILED" }, 422);
  if (process.env.NODE_ENV === "development") console.error("Admin request could not be completed", error);
  else console.error("Admin request could not be completed");
  return adminResponse({ error: "UNAVAILABLE" }, 503);
}

export function adminRoute<T extends unknown[]>(handler: (...args: T) => Promise<Response>) {
  return async (...args: T) => {
    try {
      return await handler(...args);
    } catch (error) {
      return adminFailure(error);
    }
  };
}

/**
 * Fixed-host and fixed-origin checks. Next rebuilds request.url internally,
 * so the Host header (the address the client actually used) is authoritative.
 * Reads only require the host; mutations also require the browser's Origin
 * and, when present, a same-origin Sec-Fetch-Site.
 */
export function checkAdminRequest(request: Request, mutation: boolean) {
  const origin = adminOrigin();
  if (!origin) throw new AdminError(503, "UNAVAILABLE");
  if (!adminClientAllowed(origin, request.headers)) throw new AdminError(404, "NOT_FOUND");
  const expectedHost = new URL(origin).host.toLowerCase();
  const host = request.headers.get("host")?.trim().toLowerCase();
  if (!host || host !== expectedHost) throw new AdminError(403, "CROSS_ORIGIN");
  const requestOrigin = request.headers.get("origin");
  if (requestOrigin !== null && requestOrigin !== origin) throw new AdminError(403, "CROSS_ORIGIN");
  if (!mutation) return;
  if (requestOrigin !== origin) throw new AdminError(403, "CROSS_ORIGIN");
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") throw new AdminError(403, "CROSS_ORIGIN");
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new AdminError(400, "INVALID_INPUT");
  }
}

export async function requireStaff(request: Request, responseHeaders?: Headers): Promise<AdminIdentity> {
  const identity = await readAdminSession(request, responseHeaders);
  if (!identity) throw new AdminError(401, "AUTH_REQUIRED");
  return identity;
}

export async function requireAdmin(request: Request): Promise<AdminIdentity> {
  const identity = await requireStaff(request);
  if (identity.role !== "admin") throw new AdminError(403, "FORBIDDEN");
  return identity;
}

export async function adminJsonBody(request: Request, limit = jsonLimit): Promise<unknown> {
  if (Number(request.headers.get("content-length") ?? 0) > limit || !request.body) {
    throw new AdminError(400, "INVALID_INPUT");
  }
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new AdminError(400, "INVALID_INPUT");
      }
      parts.push(value);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts)));
  } catch (error) {
    if (error instanceof AdminError) throw error;
    throw new AdminError(400, "INVALID_INPUT");
  } finally {
    reader.releaseLock();
  }
}

/**
 * Binary uploads use the same fixed host/origin checks as JSON mutations, but
 * accept only the two raster image types. SVG, remote URLs and arbitrary
 * content types are rejected before the body is read.
 */
export async function readAdminUpload(request: Request, limit: number) {
  const origin = adminOrigin();
  if (!origin) throw new AdminError(503, "UNAVAILABLE");
  if (!adminClientAllowed(origin, request.headers)) throw new AdminError(404, "NOT_FOUND");
  const expectedHost = new URL(origin).host.toLowerCase();
  if (request.headers.get("host")?.trim().toLowerCase() !== expectedHost) throw new AdminError(403, "CROSS_ORIGIN");
  const requestOrigin = request.headers.get("origin");
  if (requestOrigin !== origin) throw new AdminError(403, "CROSS_ORIGIN");
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") throw new AdminError(403, "CROSS_ORIGIN");
  const type = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (type !== "image/png" && type !== "image/webp") throw new AdminError(415, "UNSUPPORTED_IMAGE");
  if (Number(request.headers.get("content-length") ?? 0) > limit || !request.body) throw new AdminError(413, "IMAGE_TOO_LARGE");
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new AdminError(413, "IMAGE_TOO_LARGE");
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return { bytes: Buffer.concat(parts), contentType: type };
}

export function appendAdminSessionCookie(headers: Headers, setCookie: string[]) {
  for (const cookie of setCookie) headers.append("Set-Cookie", cookie);
}

export function clearAdminSessionCookie(headers: Headers) {
  const name = adminSessionCookieName();
  headers.append("Set-Cookie", [
    `${name}=`,
    "Path=/admin",
    "HttpOnly",
    "SameSite=Strict",
    "Max-Age=0",
    adminSecureCookies() ? "Secure" : "",
  ].filter(Boolean).join("; "));
}
