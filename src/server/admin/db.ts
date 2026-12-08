import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { adminDatabaseUrl } from "./config";
import * as schema from "./schema";

function connect(connectionString: string) {
  const pool = new Pool({ connectionString, max: 4, connectionTimeoutMillis: 2500, statement_timeout: 5000 });
  pool.on("error", () => console.error("Admin PostgreSQL connection dropped"));
  return { pool, db: drizzle(pool, { schema }) };
}

const cache = globalThis as typeof globalThis & { dshAdminConnection?: ReturnType<typeof connect> };

export function adminDatabase() {
  const url = adminDatabaseUrl();
  if (!url) throw new Error("Admin database is unconfigured");
  return (cache.dshAdminConnection ??= connect(url)).db;
}

export async function closeAdminDatabase() {
  const connection = cache.dshAdminConnection;
  delete cache.dshAdminConnection;
  await connection?.pool.end();
}
