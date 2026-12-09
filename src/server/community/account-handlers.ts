import { accountLimit } from "./account-limits";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { readPublicCatalog } from "../catalog/public-runtime";
import type { AccountSession, OwnProfile } from "../../lib/community";
import { activity, favoriteIds, importFavorites, setFavorite } from "./account-store";
import { nicknameReviewStatus, readSession } from "./auth";
import { contributionHistory, getContributionSummary } from "./contributions";
import { loginProviders } from "./wechat-config";
import { loginMethods } from "./wechat-store";
import { jsonBody, requirePublicPlugin, requireViewer, requireWriter, response, route } from "./http";
import { CommunityError } from "./store";
import { database } from "./db";
import { githubName } from "./github-profile";
import { user as siteUser } from "./auth-schema";
import { setPublicProfileVisibility, toPublicProfileState } from "./public-profile";
import { profileInput, publicProfile, readActivityCursor, readCursor } from "./validation";

function ownProfile(user: Parameters<typeof publicProfile>[0], status: "pending" | "rejected" | null): OwnProfile {
  return { ...publicProfile(user), ...(status && { nicknameReview: { status } }) };
}

export const getSession = route(async (request: Request) => {
  const headers = new Headers();
  const session = await readSession(request, headers);
  const user = session?.user;
  const providers = loginProviders();
  const account = user ? await Promise.all([
    loginMethods(process.env.WECHAT_APP_ID?.trim(), user.id), favoriteIds(user.id), getContributionSummary(user.id),
  ]) : null;
  return response({
    loginAvailable: Boolean(providers.github || providers.wechat),
    loginProviders: providers,
    loginMethods: account?.[0],
    viewer: user && account ? {
      id: user.id, ...ownProfile(user, session.nicknameReviewStatus), contributionLevel: account[2].level, joinedAt: user.createdAt.toISOString(),
      publicProfile: toPublicProfileState(user),
    } : null,
    favoriteIds: account?.[1] ?? [],
  } satisfies AccountSession, 200, headers);
});

export const patchProfile = route(async (request: Request) => {
  const id = await requireWriter(request);
  await accountLimit(id, "profile");
  const { name, avatarPreset } = profileInput.parse(await jsonBody(request));
  const [updated] = await database().update(siteUser).set({
    ...(name !== undefined && {
      requestedNickname: name,
      nicknameRequestId: sql`case when ${siteUser.requestedNickname} = ${name}
        then coalesce(${siteUser.nicknameRequestId}, gen_random_uuid()) else gen_random_uuid() end`,
    }),
    profileAvatar: avatarPreset,
  })
    .where(and(eq(siteUser.id, id), eq(siteUser.status, "active")))
    .returning({
      id: siteUser.id, email: siteUser.email, image: siteUser.image,
      nicknameReviewStatus,
      githubName: githubName(siteUser), approvedNickname: siteUser.approvedNickname, profileAvatar: siteUser.profileAvatar,
    });
  if (!updated) throw new CommunityError(401, "SIGN_IN_REQUIRED");
  return response(ownProfile(updated, updated.nicknameReviewStatus));
});

export const patchPublicProfile = route(async (request: Request) => {
  const id = await requireWriter(request);
  await accountLimit(id, "profile");
  const input = z.strictObject({
    enabled: z.boolean().optional(),
    showFavorites: z.boolean().optional(),
  }).refine(value => value.enabled !== undefined || value.showFavorites !== undefined).parse(await jsonBody(request));
  return response(await setPublicProfileVisibility(id, input));
});

export const getContributions = route(async (request: Request) => {
  const user = await requireViewer(request);
  let cursor;
  try {
    cursor = readCursor(new URL(request.url).searchParams.get("cursor"));
  } catch {
    throw new CommunityError(400, "INVALID_CURSOR");
  }
  return response(await contributionHistory(user.id, cursor));
});

export const getActivity = route(async (request: Request) => {
  const user = await requireViewer(request);
  const params = new URL(request.url).searchParams;
  const tab = z.enum(["favorites", "ratings", "comments"]).parse(params.get("tab"));
  let cursor;
  try {
    cursor = readActivityCursor(params.get("cursor"), tab === "comments");
  } catch {
    throw new CommunityError(400, "INVALID_CURSOR");
  }
  const catalog = await readPublicCatalog();
  const page = await activity(user.id, tab, cursor, catalog);
  return response({ ...page, rows: page.rows.map(row => {
    const { id, name, category, summary, repositoryUrl } = catalog.publicPlugin(row.pluginId)!;
    return { ...row, plugin: { id, name, category, summary, repositoryUrl } };
  }) });
});

export const putFavorite = route(async (request: Request, context: { params: Promise<{ id: string }> }) => {
  const userId = await requireWriter(request);
  await accountLimit(userId, "favorite");
  const catalog = await readPublicCatalog();
  const pluginId = await requirePublicPlugin((await context.params).id, catalog);
  const { saved } = z.strictObject({ saved: z.boolean() }).parse(await jsonBody(request));
  await setFavorite(userId, pluginId, saved, catalog);
  return response({ favoriteIds: await favoriteIds(userId, catalog) });
});

export const postFavoriteImport = route(async (request: Request) => {
  const userId = await requireWriter(request);
  await accountLimit(userId, "import");
  const catalog = await readPublicCatalog();
  const { ids } = z.strictObject({ ids: z.array(z.string().min(1).max(120)).max(catalog.publicCommunityPluginIds.length + 32) }).parse(await jsonBody(request));
  await importFavorites(userId, Array.from(new Set(ids.filter(id => catalog.publicPlugin(id)))), catalog);
  return response({ favoriteIds: await favoriteIds(userId, catalog) });
});
