import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import { catalogDatabaseUrl } from "./config";
import * as schema from "./schema";

function connect(connectionString: string) {
  const pool = new Pool({
    connectionString,
    max: 5,
    connectionTimeoutMillis: 2500,
    statement_timeout: 15_000,
    idle_in_transaction_session_timeout: 20_000,
  });
  pool.on("error", () => console.error("Catalog PostgreSQL connection dropped"));
  return { pool, db: drizzle(pool, { schema }) };
}

const cache = globalThis as typeof globalThis & { dshCatalogConnection?: ReturnType<typeof connect> };

export function catalogDatabase() {
  const url = catalogDatabaseUrl();
  if (!url) throw new Error("Catalog database is unconfigured");
  return (cache.dshCatalogConnection ??= connect(url)).db;
}

export async function catalogPool() {
  const url = catalogDatabaseUrl();
  if (!url) throw new Error("Catalog database is unconfigured");
  return (cache.dshCatalogConnection ??= connect(url)).pool;
}

export async function closeCatalogDatabase() {
  const connection = cache.dshCatalogConnection;
  delete cache.dshCatalogConnection;
  await connection?.pool.end();
}

export function catalogDatabaseOnClient(client: PoolClient) {
  return drizzle(client, { schema });
}

export type CatalogDatabase = ReturnType<typeof catalogDatabase>;
export type CatalogTransaction = Parameters<Parameters<CatalogDatabase["transaction"]>[0]>[0];
export type CatalogWriter = CatalogDatabase | CatalogTransaction;
