import { z } from "zod";
import { communityRequestUrlLimit } from "../../lib/community";
import { readPublicCatalog } from "../catalog/public-runtime";
import { sessionUser } from "./auth";
import { communityOrigin } from "./config";
import { CommunityError } from "./store";

import { accountLimit } from "./account-limits";
import { requestRetryAfter } from "./request-budget";

const noStore = "private, no-store";
const bodyLimit = 16_384;

export function response(data: unknown, status = 200, headers = new Headers()) {
  headers.set("Cache-Control", noStore);
  headers.set("X-Content-Type-Options", "nosniff");
  return Response.json(data, { status, headers });
}

export function failure(error: unknown) {
  if (error instanceof CommunityError) {
    const result = response({ error: error.code }, error.status);
    if (error.retryAfter) result.headers.set("Retry-After", String(error.retryAfter));
    return result;
  }
  if (error instanceof z.ZodError) return response({ error: "INVALID_INPUT" }, 400);
  console.error("Community request could not be completed");
  return response({ error: "UNAVAILABLE" }, 503);
}

export function route<T extends unknown[]>(handler: (...args: T) => Promise<Response>) {
  return async (...args: T) => {
    try {
      const request = args[0];
      if (request instanceof Request) {
        if (request.url.length > communityRequestUrlLimit) throw new CommunityError(414, "INVALID_INPUT");
        const retryAfter = requestRetryAfter(request);
        if (retryAfter) throw new CommunityError(429, "RATE_LIMITED", retryAfter);
      }
      return await handler(...args);
    } catch (error) {
      return failure(error);
    }
  };
}

export async function requirePublicPlugin(id: string, catalog?: Awaited<ReturnType<typeof readPublicCatalog>>) {
  if (!id || id.length > 120) throw new CommunityError(404, "NOT_FOUND");
  if (!(catalog ?? await readPublicCatalog()).publicPlugin(id)) throw new CommunityError(404, "NOT_FOUND");
  return id;
}

const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function sameLoopbackOrigin(requestOrigin: string | null, expected: string) {
  if (requestOrigin === expected) return true;
  if (!requestOrigin) return false;
  try {
    const actual = new URL(requestOrigin);
    const target = new URL(expected);
    return actual.protocol === target.protocol && actual.port === target.port &&
      loopbackHosts.has(actual.hostname) && loopbackHosts.has(target.hostname);
  } catch {
    return false;
  }
}

export function checkOrigin(request: Request) {
  const origin = communityOrigin();
  if (!origin) throw new CommunityError(503, "UNAVAILABLE");
  const requestOrigin = request.headers.get("origin");
  // Alternate preview ports are allowed only when both configured and request
  // origins are loopback. Production writes must match the configured origin.
  const requestUrl = new URL(request.url);
  if (loopbackHosts.has(new URL(origin).hostname) && loopbackHosts.has(requestUrl.hostname) &&
      sameLoopbackOrigin(requestOrigin, requestUrl.origin)) return;
  if (!sameLoopbackOrigin(requestOrigin, origin)) throw new CommunityError(403, "CROSS_ORIGIN");
}

export async function requireWriter(request: Request) {
  checkOrigin(request);
  const id = (await requireViewer(request)).id;
  await accountLimit(id, "write");
  return id;
}

export async function requireViewer(request: Request) {
  const user = await sessionUser(request);
  if (!user) throw new CommunityError(401, "SIGN_IN_REQUIRED");
  const expected = request.headers.get("x-account-id");
  if (expected !== null && expected !== user.id) throw new CommunityError(409, "ACCOUNT_CHANGED");
  return user;
}

export async function jsonBody(request: Request, timeoutMs = 10_000): Promise<unknown> {
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > bodyLimit)) {
    throw new CommunityError(400, "INVALID_INPUT");
  }
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json" ||
      Number(request.headers.get("content-length") ?? 0) > bodyLimit) {
    throw new CommunityError(400, "INVALID_INPUT");
  }
  if (!request.body) throw new CommunityError(400, "INVALID_INPUT");
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("Body timeout"));
      void reader.cancel().catch(() => {});
    }, timeoutMs);
  });
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), deadline]);
      if (done) break;
      size += value.byteLength;
      if (size > bodyLimit) {
        void reader.cancel().catch(() => {});
        throw new CommunityError(400, "INVALID_INPUT");
      }
      parts.push(value);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts)));
  } catch {
    throw new CommunityError(400, "INVALID_INPUT");
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}
