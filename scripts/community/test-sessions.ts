import { randomUUID } from "node:crypto";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth/minimal";
import { testUtils } from "better-auth/plugins";
import { database } from "../../src/server/community/db";
import * as schema from "../../src/server/community/auth-schema";
import { communityOrigin } from "../../src/server/community/config";
import { reviewCommentIn } from "../../src/server/community/store";

export async function approveFixtureComment(id: string, revision = 1) {
  assertTestEnvironment();
  await database().transaction(tx => reviewCommentIn(tx, id, revision, "approve", "isolated-test"));
}

export function assertTestEnvironment() {
  const error = "Community tests require their separate loopback database and preview; use npm run test:db with the preview option";
  let db: URL;
  try { db = new URL(process.env.DATABASE_URL ?? ""); }
  catch { throw new Error(error); }
  const origin = communityOrigin();
  if (db.protocol !== "postgresql:" || db.hostname !== "127.0.0.1" || db.pathname !== "/dsh_picks_test" ||
      db.username !== "dsh_picks_test" || !db.port || db.port === "55432" ||
      !origin || new URL(origin).hostname !== "127.0.0.1" || origin === "http://127.0.0.1:3213") {
    throw new Error(error);
  }
  return origin;
}

export async function testSessions() {
  const baseURL = assertTestEnvironment();
  const auth = betterAuth({
    baseURL,
    secret: process.env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(database(), { provider: "pg", schema, transaction: true }),
    advanced: { database: { generateId: "uuid" } },
    plugins: [testUtils()],
    logger: { disabled: true },
  });
  return (await auth.$context).test;
}

export async function makeTestUser(test: Awaited<ReturnType<typeof testSessions>>, name: string) {
  const user = await test.saveUser(test.createUser({ id: randomUUID(), email: randomUUID() + "@example.test", name }));
  return { user, login: await test.login({ userId: user.id }) };
}
