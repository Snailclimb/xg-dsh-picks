import { and, count, desc, eq, sql, type SQLWrapper } from "drizzle-orm";
import { canonicalPluginId, publicCommunityPluginIds } from "../../data/public-catalog";
import { activeContributionMinimum, type ContributionLevel, type ContributionPage } from "../../lib/contributions";
import { readPublicCatalog } from "../catalog/public-runtime";
import { database } from "./db";
import { contributions, feedback, seniorContributors } from "./schema";
import { writeCursor, type Cursor } from "./validation";

const redirects = JSON.stringify(Object.fromEntries(publicCommunityPluginIds
  .map(id => [id, canonicalPluginId(id)])
  .filter(([id, canonical]) => id !== canonical)));

// Both the account and discussion DTOs use the same level calculation.
export function contributionLevelFor(userId: string | SQLWrapper) {
  return sql<ContributionLevel>`case when exists (
      select 1 from ${seniorContributors} where ${seniorContributors.userId} = ${userId}
    ) then 4 else (
      select case
        when count(*) >= ${activeContributionMinimum.records} and count(distinct coalesce(
          ${redirects}::jsonb ->> ${contributions.pluginId}, ${contributions.pluginId}
        )) >= ${activeContributionMinimum.plugins} then 3
        when count(*) > 0 then 2
        else 1
      end from ${feedback}
      inner join ${contributions} on ${contributions.feedbackId} = ${feedback.id}
      where ${feedback.userId} = ${userId}
    ) end`;
}

export async function getContributionSummary(userId: string) {
  const [row] = await database().select({
    level: contributionLevelFor(userId),
    total: count(contributions.feedbackId),
  }).from(feedback)
    .innerJoin(contributions, eq(contributions.feedbackId, feedback.id))
    .where(eq(feedback.userId, userId));
  return row;
}

export async function contributionHistory(userId: string, cursor?: Cursor): Promise<ContributionPage> {
  const catalog = await readPublicCatalog();
  const limit = 20;
  const rows = await database().select({
    id: contributions.feedbackId,
    kind: contributions.kind,
    pluginId: contributions.pluginId,
    createdAt: contributions.acceptedAt,
  }).from(feedback).innerJoin(contributions, eq(contributions.feedbackId, feedback.id))
    .where(and(eq(feedback.userId, userId), cursor
      ? sql`(${contributions.acceptedAt}, ${contributions.feedbackId}) < (${cursor.createdAt.toISOString()}::timestamptz, ${cursor.id}::uuid)`
      : undefined))
    .orderBy(desc(contributions.acceptedAt), desc(contributions.feedbackId)).limit(limit + 1);
  return {
    rows: rows.slice(0, limit).map(({ id, kind, pluginId, createdAt }) => {
      const plugin = catalog.publicPlugin(catalog.canonicalPluginId(pluginId));
      return { id, kind, acceptedAt: createdAt.toISOString(), plugin: plugin ? { id: plugin.id, name: plugin.name } : null };
    }),
    nextCursor: rows.length > limit ? writeCursor(rows[limit - 1]) : null,
  };
}
