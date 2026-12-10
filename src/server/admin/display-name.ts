import { sql } from "drizzle-orm";
import { user } from "../community/auth-schema";

// Older provider profiles can contain an email in the display-name field itself.
const name = sql`coalesce(${user.approvedNickname}, ${user.profileName}, ${user.name})`;
export const siteUserName = sql<string>`case when position('@' in ${name}) > 0 then '站点用户' else ${name} end`;
