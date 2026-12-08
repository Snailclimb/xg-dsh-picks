import { createHash } from "node:crypto";
import { z } from "zod";
import { readSession } from "./auth";
import { communityOrigin, githubCredentials } from "./config";
import { checkOrigin, response, route } from "./http";
import { CommunityError } from "./store";
import { wechatLoginConfig } from "./wechat-config";
import { clearProof, newProof, requestProof } from "./wechat-cookies";
import { createChallenge, finishGithubLink, githubLinkProof, loginMethods } from "./wechat-store";
import { currentBrowserSession } from "./wechat-routes";

const statePrefix = "dsh-link-";
const callbackPath = "/api/auth/callback/github";
const tokenData = z.object({ access_token: z.string().min(1).max(1000), token_type: z.literal("bearer") });
const userData = z.object({ id: z.number().int().safe().positive() });
const profilePath = "/account?tab=profile";

function configuration() {
  const config = wechatLoginConfig();
  const credentials = githubCredentials();
  if (!config || !credentials) throw new CommunityError(503, "UNAVAILABLE");
  return { config, credentials, redirectUri: communityOrigin()! + callbackPath };
}

export const postGithubLink = route(async (request: Request) => {
  checkOrigin(request);
  const { config, credentials, redirectUri } = configuration();
  const current = (await currentBrowserSession(request, true))!;
  const methods = await loginMethods(config.appId, current.userId);
  if (!methods.wechat || methods.github) throw new CommunityError(409, "IDENTITY_ALREADY_LINKED");
  const created = newProof(request, config);
  const { id, pkceVerifier } = await createChallenge(config, created.proof, {
    purpose: "github", destination: profilePath, current, headers: request.headers,
  });
  const authorize = new URL("https://github.com/login/oauth/authorize");
  authorize.search = new URLSearchParams({
    client_id: credentials.clientId, redirect_uri: redirectUri, state: statePrefix + id, allow_signup: "false",
    code_challenge: createHash("sha256").update(pkceVerifier!).digest("base64url"), code_challenge_method: "S256",
  }).toString();
  const output = response({ url: authorize.href });
  created.setCookies(output, id);
  return output;
});

export function isGithubLink(request: Request) {
  return new URL(request.url).searchParams.getAll("state").some(state => state.startsWith(statePrefix));
}

export async function exchangeGithubIdentity(code: string, verifier: string, credentials: NonNullable<ReturnType<typeof githubCredentials>>,
  redirectUri: string, http = fetch) {
  const signal = AbortSignal.timeout(7_000);
  const tokenResponse = await http("https://github.com/login/oauth/access_token", {
    method: "POST", redirect: "error", signal,
    headers: { Accept: "application/json" },
    body: new URLSearchParams({ client_id: credentials.clientId, client_secret: credentials.clientSecret,
      code, redirect_uri: redirectUri, code_verifier: verifier }),
  });
  if (!tokenResponse.ok) throw new CommunityError(502, "GITHUB_LINK_FAILED");
  const token = tokenData.parse(await tokenResponse.json());
  const identityResponse = await http("https://api.github.com/user", {
    redirect: "error", signal, headers: { Accept: "application/vnd.github+json", Authorization: "Bearer " + token.access_token },
  });
  if (!identityResponse.ok) throw new CommunityError(502, "GITHUB_LINK_FAILED");
  return String(userData.parse(await identityResponse.json()).id);
}

export async function getGithubLink(request: Request, exchange = exchangeGithubIdentity) {
  const query = new URL(request.url).searchParams;
  const id = query.getAll("state").length === 1
    ? z.uuid().safeParse(query.get("state")?.slice(statePrefix.length)).data : undefined;
  let result = "failed";
  try {
    const { config, credentials, redirectUri } = configuration();
    const proof = id && requestProof(request, config, id);
    if (id && proof) {
      const current = (await readSession(request))?.session ?? null;
      const verifier = await githubLinkProof(config, proof, id, current);
      if (query.get("error") === "access_denied") {
        await finishGithubLink(config, proof, id, current);
        result = "cancelled";
      } else {
        const code = query.getAll("code").length === 1 ? query.get("code") : null;
        if (!code || code.length > 512) throw new CommunityError(400, "GITHUB_LINK_FAILED");
        const githubId = await exchange(code, verifier, credentials, redirectUri);
        await finishGithubLink(config, proof, id, current, githubId);
        result = "linked";
      }
    }
  } catch (error) {
    if (error instanceof CommunityError && error.code === "IDENTITY_ALREADY_LINKED") result = "conflict";
    if (error instanceof CommunityError && error.code === "RECENT_SIGN_IN_REQUIRED") result = "expired";
  }
  const output = new Response(null, { status: 303, headers: {
    Location: profilePath + "&githubLink=" + result, "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer",
  } });
  return id ? clearProof(output, id) : output;
}
