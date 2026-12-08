import { sql } from "drizzle-orm";
import { database } from "./db";
import { rateLimit } from "./auth-schema";
import { CommunityError } from "./store";

const limits = { write: 120, profile: 10, favorite: 60, import: 5 } as const;
/** Atomic fixed windows shared by all app workers, including rejected input attempts. */
export async function accountLimit(userId: string, action: keyof typeof limits) {
  const now = sql`floor(extract(epoch from statement_timestamp()) * 1000)::bigint`;
  const expired = sql`${rateLimit.lastRequest} <= ${now} - 60000`;
  const rows = await database().insert(rateLimit)
    .values({ key: `community-budget:${action}:${userId}`, count: 1, lastRequest: now })
    .onConflictDoUpdate({ target: rateLimit.key, set: {
      count: sql`case when ${expired} then 1 else ${rateLimit.count} + 1 end`,
      lastRequest: sql`case when ${expired} then ${now} else ${rateLimit.lastRequest} end`,
    }, setWhere: sql`${expired} or ${rateLimit.count} < ${limits[action]}` }).returning({ id: rateLimit.id });
  if (!rows.length) throw new CommunityError(429, "RATE_LIMITED", 60);
}
