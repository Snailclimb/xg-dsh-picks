import { migrate } from "drizzle-orm/node-postgres/migrator";
import { closeDatabase, database } from "../../src/server/community/db";

async function main() {
  try {
    await migrate(database(), { migrationsFolder: "drizzle" });
    console.log("社区数据库迁移完成");
  } finally {
    await closeDatabase();
  }
}

main().catch(() => {
  console.error("社区数据库迁移失败。请检查 DATABASE_URL、数据库连接和迁移文件。");
  process.exitCode = 1;
});
