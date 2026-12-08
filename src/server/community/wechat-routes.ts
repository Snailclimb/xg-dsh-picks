import { readPublicCatalog } from "../catalog/public-runtime";
import { z } from "zod";
import { ensureCommunitySessionGuard, readSession } from "./auth";
import { checkOrigin, jsonBody, response, route } from "./http";
import { loginInput, targetLocation } from "./login-destination";
import { CommunityError } from "./store";
import { wechatLoginConfig, wechatWebhookConfig } from "./wechat-config";
import { clearProof, existingBrowserKey, newProof, requestProof } from "./wechat-cookies";
import { cancelChallenge, challengeStatus, createChallenge, invalidateWechatBrowser, limitWechatStatus, startBrowserTransition } from "./wechat-store";

function configuration() {
  const config = wechatLoginConfig();
  if (!config) throw new CommunityError(503, "UNAVAILABLE");
  return config;
}

export async function currentBrowserSession(request: Request, binding: boolean | "if-signed-in" = false) {
  const current = (await readSession(request))?.session ?? null;
  if ((binding === true || (binding === "if-signed-in" && current)) &&
      (!current || request.headers.get("x-account-id") !== current.userId)) {
    throw new CommunityError(current ? 409 : 401, current ? "ACCOUNT_CHANGED" : "SIGN_IN_REQUIRED");
  }
  return current;
}

export async function invalidateBrowserOnAuth(request: Request) {
  const config = wechatWebhookConfig();
  const key = config && existingBrowserKey(request, config);
  if (key) await invalidateWechatBrowser(key);
}

export async function duringBrowserAuthChange(request: Request, action: () => Promise<Response>) {
  const config = wechatWebhookConfig();
  const key = config && existingBrowserKey(request, config);
  if (!key) return action();
  const finish = await startBrowserTransition(key);
  try { return await action(); }
  finally {
    // Do not discard a completed authentication response if releasing the
    // fence fails. The short lease will still end without operator action.
    await finish().catch(() => { console.error("Could not release account transition"); });
  }
}

export const postWechat = route(async (request: Request) => {
  checkOrigin(request);
  const config = configuration();
  const input = z.discriminatedUnion("purpose", [
    z.strictObject({ purpose: z.literal("login"), method: z.literal("verification-code").optional(), destination: loginInput }),
    z.strictObject({ purpose: z.literal("link"), method: z.literal("verification-code").optional() }),
  ]).parse(await jsonBody(request));
  const current = await currentBrowserSession(request, input.purpose === "link");
  const target = input.purpose === "login" ? targetLocation(input.destination, (await readPublicCatalog()).publicPlugin) : { path: "/account?tab=profile", anchor: "" };
  const destination = target.path + (target.anchor ? "#" + target.anchor : "");
  const created = newProof(request, config);
  const result = await createChallenge(config, created.proof, { purpose: input.purpose, method: input.method, destination, current, headers: request.headers });
  const output = response({ id: result.id, ...(result.code ? { code: result.code } : {}), expiresAt: result.expiresAt }, 201);
  created.setCookies(output, result.id);
  return output;
});

type Context = { params: Promise<{ id: string }> };
async function challenge(request: Request, context: Context) {
  const config = configuration();
  const id = z.uuid().parse((await context.params).id);
  const proof = requestProof(request, config, id);
  if (!proof) throw new CommunityError(404, "WECHAT_CHALLENGE_GONE");
  return { config, id, proof };
}

export const getWechatStatus = route(async (request: Request, context: Context) => {
  const key = existingBrowserKey(request, configuration());
  if (key) await limitWechatStatus(key);
  const { config, id, proof } = await challenge(request, context);
  return response(await challengeStatus(config, proof, id, await currentBrowserSession(request)));
});

export const deleteWechat = route(async (request: Request, context: Context) => {
  checkOrigin(request);
  const { config, id, proof } = await challenge(request, context);
  await cancelChallenge(config, proof, id);
  return clearProof(response({ cancelled: true }), id);
});

export const postWechatCompletion = route(async (request: Request, context: Context) => {
  checkOrigin(request);
  const { id } = await challenge(request, context);
  const { confirmation, verificationCode } = z.strictObject({
    verificationCode: z.string().regex(/^\d{6}$/).optional(),
    confirmation: z.string().trim().toUpperCase().regex(/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/).optional(),
  }).parse(await jsonBody(request));
  const current = await currentBrowserSession(request, confirmation !== undefined ? true : "if-signed-in");
  const auth = await ensureCommunitySessionGuard();
  if (!auth) throw new CommunityError(503, "UNAVAILABLE");
  const result = await auth.api.completeWechat({
    asResponse: true, request, headers: request.headers,
    body: { id, confirmation, verificationCode, current: current && { id: current.id, userId: current.userId, createdAt: current.createdAt.toISOString() } },
  });
  if (!result.ok) return result;
  result.headers.set("Cache-Control", "private, no-store");
  result.headers.set("X-Content-Type-Options", "nosniff");
  return clearProof(result, id);
});
