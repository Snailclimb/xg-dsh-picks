import { and, eq, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { account } from "./auth-schema";

// Only the OAuth identity supplies the default. Local nickname submissions live in separate columns.
export function githubName(member: { id: AnyPgColumn; name: AnyPgColumn }) {
  const linked = and(eq(account.providerId, "github"), eq(account.userId, member.id));
  return sql<string | null>`case when exists (select 1 from ${account} where ${linked}) then ${member.name} end`;
}
