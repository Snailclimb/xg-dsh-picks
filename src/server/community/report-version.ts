import { sql } from "drizzle-orm";

export const reportFingerprint = sql<string>`md5(string_agg(user_id::text || ':' || coalesce(result, ''), ',' order by user_id))`;
