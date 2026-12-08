// Read-only gate for application deployments. Allow later, compatible migrations on rollback.
import { readMigrationFiles } from "drizzle-orm/migrator";
import pg from "pg";

const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
try {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const required = readMigrationFiles({ migrationsFolder: "drizzle" });
  await client.connect();
  const { rows } = await client.query("SELECT created_at, hash FROM drizzle.__drizzle_migrations ORDER BY id");
  if (!required.length || required.some(({ folderMillis, hash }, i) =>
    Number(rows[i]?.created_at) !== folderMillis || rows[i]?.hash !== hash)) {
    throw new Error("Missing or different migration history");
  }
  console.log("Database contains the release migration history.");
} catch {
  console.error("Database preflight failed. Check connectivity, backup and migration history before promotion.");
  process.exitCode = 1;
} finally {
  await client.end();
}
