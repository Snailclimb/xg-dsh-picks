import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { maxListEntries, maxNoteLength, type ListLibrary, type PluginList, type SharedPluginList } from "../../lib/plugin-lists";
import { publicProfileHref } from "../../lib/public-profile";
import { readPublicCatalog } from "../catalog/public-runtime";
import { favoriteIds } from "./account-store";
import { database } from "./db";
import { githubName } from "./github-profile";
import { jsonBody, requireViewer, requireWriter, response, route } from "./http";
import { pluginListItems as items, pluginLists as lists, user } from "./schema";
import { CommunityError } from "./store";
import { publicProfile } from "./validation";

type Catalog = Awaited<ReturnType<typeof readPublicCatalog>>;
type Context = { params: Promise<{ id: string }> };
const version = z.number().int().nonnegative();
const content = z.strictObject({
  revision: version, title: z.string().trim().min(1).max(80),
  entries: z.array(z.strictObject({ pluginId: z.string().min(1).max(120), note: z.string().trim().max(maxNoteLength) })).min(1).max(maxListEntries),
});
const shareInput = z.strictObject({
  shared: z.boolean().optional(),
  listedOnProfile: z.boolean().optional(),
  revision: version.positive(),
}).refine(input => input.shared !== undefined || input.listedOnProfile !== undefined);

async function readLists(where: SQL, catalog: Catalog) {
  const rows = await database().select({
    id: lists.id, title: lists.title, shareToken: lists.shareToken, listedOnProfile: lists.listedOnProfile, revision: lists.revision,
    pluginId: items.pluginId, note: items.note,
  }).from(lists).innerJoin(user, and(eq(user.id, lists.ownerId), eq(user.status, "active")))
    .leftJoin(items, eq(items.listId, lists.id)).where(where).orderBy(asc(lists.title), asc(lists.id), asc(items.position));
  const result = new Map<string, PluginList>();
  for (const { pluginId, note, ...list } of rows) {
    const current = result.get(list.id) ?? { ...list, entries: [] };
    result.set(list.id, current);
    if (!pluginId) continue;
    const id = catalog.canonicalPluginId(pluginId);
    if (catalog.publicPlugin(id) && !current.entries.some(entry => entry.pluginId === id)) {
      current.entries.push({ pluginId: id, note: note ?? "" });
    }
  }
  return [...result.values()];
}

export async function sharedList(token: string, catalog: Catalog): Promise<SharedPluginList | undefined> {
  if (!z.uuid().safeParse(token).success) return;
  const rows = await database().select({
    id: lists.id, title: lists.title, shareToken: lists.shareToken, listedOnProfile: lists.listedOnProfile, revision: lists.revision,
    pluginId: items.pluginId, note: items.note,
    ownerId: user.id, ownerEmail: user.email, ownerImage: user.image,
    ownerGithubName: githubName(user), ownerApprovedNickname: user.approvedNickname, ownerProfileAvatar: user.profileAvatar,
    ownerProfilePublic: user.profilePublic, ownerPublicId: user.publicId,
  }).from(lists)
    .innerJoin(user, and(eq(user.id, lists.ownerId), eq(user.status, "active")))
    .leftJoin(items, eq(items.listId, lists.id))
    .where(eq(lists.shareToken, token))
    .orderBy(asc(items.position));
  if (!rows.length) return;
  const first = rows[0];
  const entries: PluginList["entries"] = [];
  for (const row of rows) {
    if (!row.pluginId) continue;
    const id = catalog.canonicalPluginId(row.pluginId);
    if (catalog.publicPlugin(id) && !entries.some(entry => entry.pluginId === id)) {
      entries.push({ pluginId: id, note: row.note ?? "" });
    }
  }
  const curator = first.listedOnProfile && first.ownerProfilePublic && first.ownerPublicId
    ? {
      ...publicProfile({
        id: first.ownerId,
        email: first.ownerEmail,
        image: first.ownerImage,
        githubName: first.ownerGithubName, approvedNickname: first.ownerApprovedNickname,
        profileAvatar: first.ownerProfileAvatar,
      }),
      profileHref: publicProfileHref(first.ownerPublicId),
    }
    : null;
  return {
    id: first.id,
    title: first.title,
    shareToken: first.shareToken,
    listedOnProfile: first.listedOnProfile,
    revision: first.revision,
    entries,
    curator,
  };
}

export const getLibrary = route(async (request: Request) => {
  const { id } = await requireViewer(request);
  const catalog = await readPublicCatalog();
  const [owned, saved] = await Promise.all([readLists(eq(lists.ownerId, id), catalog), favoriteIds(id, catalog)]);
  const favorites = [...new Set(saved.map(catalog.canonicalPluginId))];
  const ids = new Set([...favorites, ...owned.flatMap(list => list.entries.map(item => item.pluginId))]);
  const names = Object.fromEntries([...ids].map(id => [id, catalog.publicPlugin(id)!.name]));
  return response({ lists: owned, names, favorites } satisfies ListLibrary);
});

export const saveList = route(async (request: Request, context: Context) => {
  const ownerId = await requireWriter(request);
  const id = z.uuid().parse((await context.params).id);
  const input = content.parse(await jsonBody(request));
  const catalog = await readPublicCatalog();
  const entries = input.entries.map(entry => ({ ...entry, pluginId: catalog.canonicalPluginId(entry.pluginId) }));
  if (entries.some(entry => !catalog.publicPlugin(entry.pluginId)) || new Set(entries.map(entry => entry.pluginId)).size !== entries.length) {
    throw new CommunityError(400, "INVALID_LIST_ITEMS");
  }
  const updated = await database().transaction(async tx => {
    const columns = { revision: lists.revision, shareToken: lists.shareToken, listedOnProfile: lists.listedOnProfile };
    const [row] = input.revision === 0
      ? await tx.insert(lists).values({ id, ownerId, title: input.title }).onConflictDoNothing().returning(columns)
      : await tx.update(lists).set({ title: input.title, revision: sql`${lists.revision} + 1` })
        .where(and(eq(lists.id, id), eq(lists.ownerId, ownerId), eq(lists.revision, input.revision))).returning(columns);
    if (!row) throw new CommunityError(409, "LIST_CHANGED");
    await tx.delete(items).where(eq(items.listId, id));
    await tx.insert(items).values(entries.map((entry, position) => ({ listId: id, ...entry, position })));
    return { id, title: input.title, entries, ...row };
  });
  return response(updated, input.revision ? 200 : 201);
});

export const shareList = route(async (request: Request, context: Context) => {
  const ownerId = await requireWriter(request);
  const id = z.uuid().parse((await context.params).id);
  const input = shareInput.parse(await jsonBody(request));
  const ensureShared = input.shared === true || input.listedOnProfile === true;
  const patch: Record<string, unknown> = { revision: sql`${lists.revision} + 1` };
  if (input.shared === false) {
    patch.shareToken = null;
    patch.listedOnProfile = false;
  } else {
    if (ensureShared) patch.shareToken = sql`coalesce(${lists.shareToken}, gen_random_uuid())`;
    if (input.listedOnProfile !== undefined) patch.listedOnProfile = input.listedOnProfile;
  }
  const [result] = await database().update(lists).set(patch)
    .where(and(eq(lists.id, id), eq(lists.ownerId, ownerId), eq(lists.revision, input.revision)))
    .returning({ revision: lists.revision, shareToken: lists.shareToken, listedOnProfile: lists.listedOnProfile });
  if (!result) throw new CommunityError(409, "LIST_CHANGED");
  return response(result);
});

export const deleteList = route(async (request: Request, context: Context) => {
  const ownerId = await requireWriter(request);
  const id = z.uuid().parse((await context.params).id);
  const input = z.strictObject({ revision: version.positive() }).parse(await jsonBody(request));
  const [deleted] = await database().delete(lists)
    .where(and(eq(lists.id, id), eq(lists.ownerId, ownerId), eq(lists.revision, input.revision)))
    .returning({ id: lists.id });
  if (!deleted) throw new CommunityError(409, "LIST_CHANGED");
  return response(deleted);
});
