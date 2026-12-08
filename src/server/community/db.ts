import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

function connect(connectionString: string) {
  const pool = new Pool({ connectionString, max: 8, connectionTimeoutMillis: 2500, statement_timeout: 5000 });
  pool.on("error", () => console.error("Community PostgreSQL connection dropped"));
  return { pool, db: drizzle(pool, { schema }) };
}

const cache = globalThis as typeof globalThis & { dshCommunityConnection?: ReturnType<typeof connect> };

export function database() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("Community database is unconfigured");
  return (cache.dshCommunityConnection ??= connect(url)).db;
}

export function communityPool() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("Community database is unconfigured");
  return (cache.dshCommunityConnection ??= connect(url)).pool;
}

export async function closeDatabase() {
  const connection = cache.dshCommunityConnection;
  delete cache.dshCommunityConnection;
  await connection?.pool.end();
}
