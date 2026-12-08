import { randomUUID } from "node:crypto";
import { z } from "zod";
import { readPublicCatalog } from "../catalog/public-runtime";
import { pluginUpdates } from "../community/schema";
import { deliverUpdates } from "../community/plugin-updates";
import { adminDatabase } from "./db";
import { assertSelfLive, lockRoleGuard } from "./guard";
import { idempotent, requireIdempotencyKey } from "./idempotency";
import { recordAudit } from "./audit";
import { AdminError } from "./http";
import type { AdminIdentity } from "./auth";

export const announcementInput = z.strictObject({
  pluginId: z.string().min(1).max(120), title: z.string().trim().min(2).max(200),
  body: z.string().trim().min(10).max(8000),
  sourceUrl: z.union([z.literal(""), z.url().max(2000).refine(value => {
    const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password;
  })]).default(""),
});

export async function publishAnnouncement(body: unknown, identity: AdminIdentity, header: string | null) {
  const input = announcementInput.parse(body);
  const catalog = await readPublicCatalog();
  const pluginId = catalog.canonicalPluginId(input.pluginId);
  if (!catalog.publicPlugins.some(plugin => plugin.id === pluginId)) throw new AdminError(422, "PLUGIN_NOT_PUBLISHED");
  const key = requireIdempotencyKey(header);
  return adminDatabase().transaction(async tx => {
    await lockRoleGuard(tx, false);
    const actor = await assertSelfLive(tx, identity);
    return (await idempotent(tx, { actorId: identity.id, action: "plugin.announcement.publish", key }, input, async () => {
      const id = "announcement:" + randomUUID();
      await tx.insert(pluginUpdates).values({ id, pluginId, kind: "announcement", title: input.title, body: input.body, sourceUrl: input.sourceUrl || null });
      await deliverUpdates(tx, undefined, catalog);
      await recordAudit({ actor: { type: actor.role === "admin" ? "admin" : "editor", id: actor.id, name: actor.username },
        action: "plugin.announcement.publish", targetType: "plugin_update", targetId: id, result: "success",
        detail: { pluginId, title: input.title },
      }, tx);
      return { id };
    })).result;
  });
}
