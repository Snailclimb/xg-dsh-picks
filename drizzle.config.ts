import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: ["./src/server/community/schema.ts", "./src/server/admin/schema.ts", "./src/server/catalog/schema.ts", "./src/server/repository-sync/schema.ts"],
  out: "./drizzle",
});
