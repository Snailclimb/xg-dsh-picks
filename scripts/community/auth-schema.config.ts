import { betterAuth } from "better-auth/minimal";

export const auth = betterAuth({
  advanced: { database: { generateId: "uuid" } },
  rateLimit: { enabled: true, storage: "database" },
});
