import { cache } from "react";
import { sql } from "drizzle-orm";
import { comments, feedback, reports, user } from "../community/schema";
import { adminDatabase } from "./db";

// A single snapshot without loading bodies, contributors, fingerprints or catalogs.
export const governanceQuery = sql`select
  (select count(*)::int from ${comments} where ${comments.status} = 'pending') as comments,
  (select count(distinct ${reports.commentId})::int from ${reports} where ${reports.handledAt} is null) as pending,
  (select count(*)::int from ${user} where ${user.status} = 'active' and ${user.nicknameRequestId} is not null) as nicknames,
  (select count(*)::int from ${feedback} where ${feedback.status} = 'pending') as feedback`;

type Counts = { comments: number; pending: number; nicknames: number; feedback: number };

// Dedupe only within this render. The shell must remain usable if a count fails.
export const governanceCounts = cache(async () => {
  try {
    const { rows } = await adminDatabase().execute<Counts>(governanceQuery);
    return rows[0];
  } catch { return null; }
});
