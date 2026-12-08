import { runWithAdapter } from "@better-auth/core/context";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { createAuthEndpoint, isAPIError } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import { isSuspendedAccountError } from "./account-status";
import * as schema from "./auth-schema";
import { wechatLoginConfig } from "./wechat-config";
import { requestProof } from "./wechat-cookies";
import { completeChallenge } from "./wechat-store";
import { CommunityError } from "./store";

const body = z.strictObject({
  id: z.uuid(),
  verificationCode: z.string().regex(/^\d{6}$/).optional(),
  confirmation: z.string().regex(/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/).optional(),
  current: z.strictObject({ id: z.uuid(), userId: z.uuid(), createdAt: z.iso.datetime() }).nullable(),
});

export const wechatAuthPlugin = {
  id: "dsh-wechat",
  endpoints: {
    completeWechat: createAuthEndpoint("/internal/complete-wechat", { method: "POST", body, requireRequest: true }, async ctx => {
      const config = wechatLoginConfig();
      if (!config || !ctx.request) throw new CommunityError(503, "UNAVAILABLE");
      const proof = requestProof(ctx.request, config, ctx.body.id);
      if (!proof) throw new CommunityError(404, "WECHAT_CHALLENGE_GONE");
      const current = ctx.body.current && { ...ctx.body.current, createdAt: new Date(ctx.body.current.createdAt) };
      let result;
      try {
        result = await completeChallenge(config, proof, ctx.body.id, current, ctx.body.confirmation, async (tx, user) => {
          const adapter = drizzleAdapter(tx, { provider: "pg", schema })(ctx.context.options);
          const session = await runWithAdapter(adapter, () => ctx.context.internalAdapter.createSession(user.id));
          if (!session) throw new CommunityError(503, "UNAVAILABLE");
          return { session, user };
        }, ctx.body.verificationCode);
      } catch (error) {
        // The trigger is the final guard if a suspension slips between the
        // explicit account lock and the session insert. The wrapped internal
        // session creator turns it into an APIError first.
        if (isSuspendedAccountError(error)) throw new CommunityError(403, "ACCOUNT_SUSPENDED");
        if (isAPIError(error) && error.body?.code === "ACCOUNT_SUSPENDED") {
          throw new CommunityError(403, "ACCOUNT_SUSPENDED");
        }
        throw error;
      }
      if (result.authenticated) await setSessionCookie(ctx, result.authenticated);
      return ctx.json({ destination: result.destination });
    }),
  },
};
