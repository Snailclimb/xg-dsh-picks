import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { maxListEntries, maxNoteLength, type ListLibrary, type PluginList } from "../../lib/plugin-lists";
import { readPublicCatalog } from "../catalog/public-runtime";
import { favoriteIds } from "./account-store";
import { database } from "./db";
import { jsonBody, requireViewer, requireWriter, response, route } from "./http";
import { pluginListItems as items, pluginLists as lists, user } from "./schema";
import { CommunityError } from "./store";

type Catalog = Awaited<ReturnType<typeof readPublicCatalog>>;
type Context = { params: Promise<{ id: string }> };
const version = z.number().int().nonnegative();
const content = z.strictObject({
  revision: version, title: z.string().trim().min(1).max(80),
  entries: z.array(z.strictObject({ pluginId: z.string().min(1).max(120), note: z.string().trim().max(maxNoteLength) })).min(1).max(maxListEntries),
});

async function readLists(where: SQL, catalog: Catalog) {
  const rows = await database().select({
    id: lists.id, title: lists.title, shareToken: lists.shareToken, revision: lists.revision,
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

export async function sharedList(token: string, catalog: Catalog) {
  if (!z.uuid().safeParse(token).success) return;
  return (await readLists(eq(lists.shareToken, token), catalog))[0];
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
    const columns = { revision: lists.revision, shareToken: lists.shareToken };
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
  const input = z.strictObject({ shared: z.boolean(), revision: version.positive() }).parse(await jsonBody(request));
  const [result] = await database().update(lists).set({
    shareToken: input.shared ? sql`coalesce(${lists.shareToken}, gen_random_uuid())` : null,
    revision: sql`${lists.revision} + 1`,
  }).where(and(eq(lists.id, id), eq(lists.ownerId, ownerId), eq(lists.revision, input.revision)))
    .returning({ revision: lists.revision, shareToken: lists.shareToken });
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
