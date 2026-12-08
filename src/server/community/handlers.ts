import { z } from "zod";
import { commentOwnershipIdLimit, type CommunityMe } from "../../lib/community";
import { readPublicCatalog } from "../catalog/public-runtime";
import { sessionUser } from "./auth";
import { loginProviders } from "./wechat-config";
import { jsonBody, requirePublicPlugin, requireViewer, requireWriter, response, route } from "./http";
import { feed, locateDiscussion, replies } from "./discussions";
import { changeComment, CommunityError, createComment, myComments, myRating, reportComment, saveRating } from "./store";
import { commentInput, editInput, publicProfile, ratingInput, readCursor, reportInput, uuid } from "./validation";

type Context = { params: Promise<{ id: string }> };


export const getCommunity = route(async (request: Request, { params }: Context) => {
  const id = await requirePublicPlugin((await params).id);
  let cursor;
  try {
    cursor = readCursor(new URL(request.url).searchParams.get("cursor"));
  } catch {
    throw new CommunityError(400, "INVALID_CURSOR");
  }
  return response(await feed(id, cursor));
});

export const getMe = route(async (request: Request, { params }: Context) => {
  const id = await requirePublicPlugin((await params).id);
  const ids = z.array(uuid).max(commentOwnershipIdLimit).parse(new URL(request.url).searchParams.getAll("comment"));
  const providers = loginProviders();
  const loginAvailable = Boolean(providers.github || providers.wechat);
  const user = request.headers.has("x-account-id") ? await requireViewer(request) : await sessionUser(request);
  const [rating, ownedCommentIds] = user ? await Promise.all([myRating(id, user.id), myComments(id, user.id, ids)]) : [null, []];
  return response({
    loginAvailable, viewer: user ? { id: user.id, ...publicProfile(user) } : null, rating, ownedCommentIds,
  } satisfies CommunityMe);
});

export const getReplies = route(async (request: Request, { params }: Context) => {
  const id = uuid.parse((await params).id);
  const search = new URL(request.url).searchParams;
  let cursor;
  try {
    cursor = readCursor(search.get("cursor"));
  } catch {
    throw new CommunityError(400, "INVALID_CURSOR");
  }
  const { pluginId, page } = await replies(id, cursor, search.get("includePreview") === "1");
  await requirePublicPlugin(pluginId);
  return response(page);
});

export const getDiscussion = route(async (_request: Request, { params }: Context) => {
  const id = uuid.parse((await params).id);
  const { pluginId, located } = await locateDiscussion(id);
  await requirePublicPlugin(pluginId);
  return response({ pluginId, ...located });
});

export const putRating = route(async (request: Request, { params }: Context) => {
  const id = await requirePublicPlugin((await params).id);
  const userId = await requireWriter(request);
  const { value } = ratingInput.parse(await jsonBody(request));
  const summary = await saveRating(id, userId, value);
  return response({ rating: value, summary });
});

export const deleteRating = route(async (request: Request, { params }: Context) => {
  const id = await requirePublicPlugin((await params).id);
  const summary = await saveRating(id, await requireWriter(request), null);
  return response({ rating: null, summary });
});

export const postComment = route(async (request: Request, { params }: Context) => {
  const id = await requirePublicPlugin((await params).id);
  const userId = await requireWriter(request);
  const key = uuid.parse(request.headers.get("idempotency-key"));
  const input = commentInput.parse(await jsonBody(request));
  const created = await createComment(id, userId, key, input);
  return response({ id: created.id }, created.replayed ? 200 : 201);
});

export const patchComment = route(async (request: Request, { params }: Context) => {
  const { publicPlugin } = await readPublicCatalog();
  const isPublic = (id: string) => Boolean(publicPlugin(id));
  const id = uuid.parse((await params).id);
  const userId = await requireWriter(request);
  await changeComment(id, userId, isPublic, editInput.parse(await jsonBody(request)));
  return response({ ok: true });
});

export const deleteComment = route(async (request: Request, { params }: Context) => {
  const { publicPlugin } = await readPublicCatalog();
  const isPublic = (id: string) => Boolean(publicPlugin(id));
  const id = uuid.parse((await params).id);
  await changeComment(id, await requireWriter(request), isPublic);
  return response({ ok: true });
});

export const postReport = route(async (request: Request, { params }: Context) => {
  const { publicPlugin } = await readPublicCatalog();
  const isPublic = (id: string) => Boolean(publicPlugin(id));
  const id = uuid.parse((await params).id);
  const userId = await requireWriter(request);
  const { reason } = reportInput.parse(await jsonBody(request));
  const created = await reportComment(id, userId, reason, isPublic);
  return response({ ok: true, created }, created ? 201 : 200);
});
