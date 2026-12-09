import { readPublicCatalog } from "../catalog/public-runtime";
import { toNextJsHandler } from "better-auth/next-js";
import { ensureCommunitySessionGuard } from "./auth";
import { isSuspendedAccountError } from "./account-status";
import { communityOrigin, githubCredentials } from "./config";
import { checkOrigin, jsonBody, requireViewer, response, route } from "./http";

import { getGithubLink, isGithubLink } from "./github-link";
import { duringBrowserAuthChange, invalidateBrowserOnAuth } from "./wechat-routes";
import { loginInput, targetLocation } from "./login-destination";
import { CommunityError } from "./store";

export const getAuth = route(async (request: Request) => {
  if (new URL(request.url).pathname !== "/api/auth/callback/github") return response({ error: "NOT_FOUND" }, 404);
  const auth = await ensureCommunitySessionGuard();
  if (!auth || !githubCredentials()) return response({ error: "UNAVAILABLE" }, 503);
  if (isGithubLink(request)) return getGithubLink(request);
  try {
    return await duringBrowserAuthChange(request, () => toNextJsHandler(auth).GET(request));
  } catch (error) {
    const busy = error instanceof CommunityError && error.code === "AUTH_TRANSITION_BUSY";
    if (busy || isSuspendedAccountError(error)) {
      const target = new URL("/auth/error", communityOrigin()!);
      target.searchParams.set("error", busy ? "AUTH_TRANSITION_BUSY" : "ACCOUNT_SUSPENDED");
      return new Response(null, {
        status: 303,
        headers: {
          Location: target.href,
          "Cache-Control": "private, no-store",
          "Referrer-Policy": "no-referrer",
        },
      });
    }
    throw error;
  }
});

export const postAuth = route(async (request: Request) => {
  const pathname = new URL(request.url).pathname;
  if (pathname !== "/api/auth/sign-in/github" && pathname !== "/api/auth/sign-out") {
    return response({ error: "NOT_FOUND" }, 404);
  }
  checkOrigin(request);
  const auth = await ensureCommunitySessionGuard();
  if (!auth) return response({ error: "UNAVAILABLE" }, 503);
  if (pathname === "/api/auth/sign-out") {
    if (request.headers.has("x-account-id")) await requireViewer(request);
    return duringBrowserAuthChange(request, () => toNextJsHandler(auth).POST(request));
  }
  if (!githubCredentials()) return response({ error: "UNAVAILABLE" }, 503);

  const { path, anchor, failurePath = path } = targetLocation(loginInput.parse(await jsonBody(request)), (await readPublicCatalog()).publicPlugin);
  await invalidateBrowserOnAuth(request);
  const hash = anchor ? "#" + anchor : "";
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  const signIn = new Request(new URL("/api/auth/sign-in/social", request.url), {
    headers, method: "POST",
    body: JSON.stringify({ provider: "github", callbackURL: path + hash,
      errorCallbackURL: failurePath + (failurePath.includes("?") ? "&" : "?") + "login=failed" + hash,
      disableRedirect: true,
    }),
  });
  return toNextJsHandler(auth).POST(signIn);
});
