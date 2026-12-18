import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import { and, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { isIP } from "node:net";
import { account, session, user } from "./auth-schema";
import { database } from "./db";
import { CommunityError } from "./store";
import { defaultWechatProfile, wechatAccountEmailSuffix } from "./wechat-profile";
import type { WechatReply } from "./wechat-protocol";
import { wechatBrowser, wechatChallenge, wechatDelivery, wechatIdentity, wechatLimit, wechatLoginCode } from "./wechat-schema";

type Tx = Parameters<Parameters<ReturnType<typeof database>["transaction"]>[0]>[0];
type Challenge = typeof wechatChallenge.$inferSelect;
export type BrowserSession = { id: string; userId: string; createdAt: Date };
export type BrowserProof = { key: string; secret: string };
type ChallengeConfig = { appId: string; hashKey: Buffer };
const active = ["pending", "confirmed"] as const;
const phraseAlphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const ttl = 5 * 60_000;
const recent = 10 * 60_000;

export function opaque() {
  return randomBytes(32).toString("base64url");
}

export function digest(config: ChallengeConfig, domain: string, value: string) {
  return createHmac("sha256", config.hashKey).update(JSON.stringify([config.appId, domain, value])).digest("hex");
}

export function browserKey(config: ChallengeConfig, secret: string) {
  return digest(config, "browser", secret);
}

function phrase() {
  return Array.from({ length: 8 }, () => phraseAlphabet[randomInt(phraseAlphabet.length)]).join("");
}

export function parseCommand(text: string) {
  const matches = /^(?:(登录|绑定)\s+)?([23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4} ?[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4})$/i.exec(text.trim());
  if (!matches) return;
  return {
    purpose: matches[1] === "绑定" ? "link" as const : "login" as const,
    phrase: matches[2].replace(" ", "").toUpperCase(),
    bare: !matches[1],
  };
}

function missing() {
  return new CommunityError(404, "WECHAT_CHALLENGE_GONE");
}

function recentlyAuthenticated(current: BrowserSession | null, now: Date) {
  if (!current || now.getTime() - current.createdAt.getTime() >= recent) {
    throw new CommunityError(403, "RECENT_SIGN_IN_REQUIRED");
  }
  return current;
}

async function freshSession(tx: Tx, current: BrowserSession | null, now: Date) {
  const { id, userId } = recentlyAuthenticated(current, now);
  // Fixed order for every linking/binding path: user row, then session row.
  // Suspension takes the same user row first, so the two transactions cannot
  // interlock and a renewed session cannot outlive a suspension.
  await lockActiveUser(tx, userId);
  const [live] = await tx.select({ id: session.id }).from(session).where(and(
    eq(session.id, id), eq(session.userId, userId), gt(session.expiresAt, now),
    gt(session.createdAt, new Date(now.getTime() - recent)),
  )).for("update");
  if (!live) throw new CommunityError(409, "ACCOUNT_CHANGED");
}

/** Locks the account row and refuses suspended or missing accounts. */
async function lockActiveUser(tx: Tx, userId: string) {
  const [row] = await tx.select({ status: user.status }).from(user).where(eq(user.id, userId)).for("update");
  if (!row) throw new CommunityError(401, "SIGN_IN_REQUIRED");
  if (row.status !== "active") throw new CommunityError(403, "ACCOUNT_SUSPENDED");
}

async function bump(tx: Tx, key: string, now: Date) {
  const [browser] = await tx.insert(wechatBrowser).values({ key, generation: 1, updatedAt: now }).onConflictDoUpdate({
    target: wechatBrowser.key,
    set: { generation: sql`${wechatBrowser.generation} + 1`, updatedAt: now },
  }).returning({ transitionUntil: wechatBrowser.transitionUntil });
  return browser;
}

export async function invalidateWechatBrowser(key: string) {
  await database().transaction(async tx => {
    const now = new Date();
    const browser = await bump(tx, key, now);
    if (browser.transitionUntil && browser.transitionUntil > now) {
      throw new CommunityError(409, "AUTH_TRANSITION_BUSY");
    }
  });
}

export async function startBrowserTransition(key: string) {
  const now = new Date();
  const id = randomUUID();
  const transitionUntil = new Date(now.getTime() + 120_000);
  const db = database();
  const [started] = await db.insert(wechatBrowser).values({ key, generation: 1, updatedAt: now, transitionId: id, transitionUntil })
    .onConflictDoUpdate({
      target: wechatBrowser.key,
      set: { generation: sql`${wechatBrowser.generation} + 1`, updatedAt: now, transitionId: id, transitionUntil },
      setWhere: or(isNull(wechatBrowser.transitionUntil), lte(wechatBrowser.transitionUntil, now)),
    }).returning({ key: wechatBrowser.key });
  if (!started) throw new CommunityError(409, "AUTH_TRANSITION_BUSY");
  return async () => {
    await db.update(wechatBrowser).set({ transitionId: null, transitionUntil: null, updatedAt: new Date() })
      .where(and(eq(wechatBrowser.key, key), eq(wechatBrowser.transitionId, id)));
  };
}

async function allow(tx: Tx, key: string, max: number, window: number, now: Date) {
  const reset = lte(wechatLimit.startedAt, new Date(now.getTime() - window));
  const [admitted] = await tx.insert(wechatLimit).values({ key, count: 1, startedAt: now }).onConflictDoUpdate({
    target: wechatLimit.key,
    set: {
      count: sql`case when ${reset} then 1 else ${wechatLimit.count} + 1 end`,
      startedAt: sql`case when ${reset} then ${now.toISOString()}::timestamptz else ${wechatLimit.startedAt} end`,
    },
    setWhere: sql`(${reset} or ${wechatLimit.count} < ${max})`,
  }).returning({ key: wechatLimit.key });
  return !!admitted;
}

function throttled(seconds: number) {
  return new CommunityError(429, "RATE_LIMITED", seconds);
}

async function cleanup(tx: Tx, now: Date) {
  const cutoff = new Date(now.getTime() - 86_400_000);
  // Bounded, nonblocking housekeeping. Active browser state always outlives its challenges.
  await tx.execute(sql`
    with old_challenges as (select id from wechat_challenge where expires_at < ${cutoff.toISOString()} limit 32 for update skip locked),
         old_messages as (select key from wechat_delivery where created_at < ${cutoff.toISOString()} limit 32 for update skip locked),
         old_limits as (select key from wechat_limit where started_at < ${cutoff.toISOString()} limit 32 for update skip locked),
         old_browsers as (select key from wechat_browser where updated_at < ${cutoff.toISOString()} limit 32 for update skip locked),
         dropped_messages as (delete from wechat_delivery where key in (select key from old_messages)),
         dropped_limits as (delete from wechat_limit where key in (select key from old_limits)),
         dropped_browsers as (delete from wechat_browser where key in (select key from old_browsers))
    delete from wechat_challenge where id in (select id from old_challenges)
  `);
}

export async function createChallenge(config: ChallengeConfig, proof: BrowserProof, input: {
  purpose: Challenge["purpose"]; method?: "verification-code"; destination: string; current: BrowserSession | null; headers: Headers;
}) {
  if (input.purpose === "login" && input.current) throw new CommunityError(409, "ACCOUNT_CHANGED");
  if (input.purpose !== "login") recentlyAuthenticated(input.current, new Date());
  const header = process.env.WECHAT_TRUSTED_IP_HEADER?.trim().toLowerCase();
  const ip = header && /^[a-z0-9-]+$/.test(header) ? input.headers.get(header)?.trim() : undefined;
  const address = ip && isIP(ip) ? digest(config, "ingress-ip", ip) : null;
  return database().transaction(async tx => {
    const now = new Date();
    if (!await allow(tx, "create:" + proof.key, 5, recent, now)) throw throttled(600);
    if (!await allow(tx, "ingress:" + (address ?? config.appId), address ? 20 : 120, recent, now)) throw throttled(600);
    await cleanup(tx, now);
    const [browser] = await tx.insert(wechatBrowser).values({ key: proof.key, updatedAt: now }).onConflictDoUpdate({
      target: wechatBrowser.key, set: { updatedAt: now },
    }).returning({ generation: wechatBrowser.generation, transitionUntil: wechatBrowser.transitionUntil });
    if (browser.transitionUntil && browser.transitionUntil > now) throw new CommunityError(409, "ACCOUNT_CHANGED");
    if (input.purpose !== "login") await freshSession(tx, input.current, now);
    const expiresAt = new Date(now.getTime() + ttl);
    for (let attempt = 0; attempt < 4; attempt++) {
      const code = input.purpose === "github" || input.method === "verification-code" ? null : phrase();
      const phraseHash = code ? digest(config, "phrase", code) : null;
      const pkceVerifier = input.purpose === "github" ? opaque() : null;
      if (phraseHash) {
        await tx.update(wechatChallenge).set({ status: "cancelled", openId: null, confirmationHash: null, phraseHash: null })
          .where(and(eq(wechatChallenge.appId, config.appId), eq(wechatChallenge.phraseHash, phraseHash),
            inArray(wechatChallenge.status, active), lte(wechatChallenge.expiresAt, now)));
      }
      const [row] = await tx.insert(wechatChallenge).values({
        purpose: input.purpose, appId: config.appId, browserKey: proof.key, generation: browser.generation,
        secretHash: digest(config, "proof", proof.secret), expiresAt, destination: input.destination,
        ownerId: input.current?.userId, sessionId: input.current?.id, pkceVerifier, phraseHash,
      }).onConflictDoNothing().returning({ id: wechatChallenge.id });
      if (row) return { id: row.id, code, expiresAt, pkceVerifier };
    }
    throw new CommunityError(503, "UNAVAILABLE");
  });
}

async function owned(tx: Tx, config: ChallengeConfig, proof: BrowserProof, id: string, now: Date) {
  const [browser] = await tx.select({ generation: wechatBrowser.generation, transitionUntil: wechatBrowser.transitionUntil }).from(wechatBrowser)
    .where(eq(wechatBrowser.key, proof.key)).for("update");
  const [record] = await tx.select().from(wechatChallenge).where(and(
    eq(wechatChallenge.id, id), eq(wechatChallenge.appId, config.appId), eq(wechatChallenge.browserKey, proof.key),
    eq(wechatChallenge.secretHash, digest(config, "proof", proof.secret)),
  )).for("update");
  if (!record || !browser || (browser.transitionUntil && browser.transitionUntil > now) || browser.generation !== record.generation || record.expiresAt <= now) throw missing();
  return record;
}

function assertOwner(record: Challenge, current: BrowserSession | null) {
  if ((current?.id ?? null) !== record.sessionId || (current?.userId ?? null) !== record.ownerId) {
    throw new CommunityError(409, "ACCOUNT_CHANGED");
  }
}

export async function limitWechatStatus(key: string) {
  const admitted = await database().transaction(async tx => {
    const [known] = await tx.select({ key: wechatBrowser.key }).from(wechatBrowser).where(eq(wechatBrowser.key, key));
    if (!known) throw missing();
    return allow(tx, "poll:" + key, 60, 60_000, new Date());
  });
  if (!admitted) throw throttled(60);
}

export async function challengeStatus(config: ChallengeConfig, proof: BrowserProof, id: string, current: BrowserSession | null) {
  return database().transaction(async tx => {
    const record = await owned(tx, config, proof, id, new Date());
    if (record.purpose === "github" || !active.some(status => status === record.status)) throw missing();
    assertOwner(record, current);
    return { status: record.status, expiresAt: record.expiresAt };
  });
}

function close(tx: Tx, record: Challenge, status: "cancelled" | "consumed") {
  return tx.update(wechatChallenge).set({ status, phraseHash: null, openId: null, confirmationHash: null, pkceVerifier: null })
    .where(eq(wechatChallenge.id, record.id));
}

export async function cancelChallenge(config: ChallengeConfig, proof: BrowserProof, id: string) {
  await database().transaction(async tx => {
    const record = await owned(tx, config, proof, id, new Date());
    if (record.purpose !== "github" && active.some(status => status === record.status)) await close(tx, record, "cancelled");
  });
}

async function lockIdentity(tx: Tx, config: ChallengeConfig, openId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${digest(config, "identity-lock", openId)}, 0))`);
}

async function issueLoginCode(tx: Tx, config: ChallengeConfig, openId: string, now: Date) {
  const sender = digest(config, "sender", openId);
  if (!await allow(tx, "otp-issue:" + sender, 5, ttl, now)
    || !await allow(tx, "otp-issue-all:" + config.appId, 60, ttl, now)) {
    return "验证码领取频繁，请在 5 分钟后回复「验证码」再试。";
  }
  await lockIdentity(tx, config, openId);
  await tx.execute(sql`delete from wechat_login_code where code_hash in (
    select code_hash from wechat_login_code where expires_at <= now() order by expires_at limit 64 for update skip locked)`);
  await tx.update(wechatLoginCode).set({ openId: null })
    .where(and(eq(wechatLoginCode.appId, config.appId), eq(wechatLoginCode.openId, openId)));
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = randomInt(1_000_000).toString().padStart(6, "0");
    const [created] = await tx.insert(wechatLoginCode).values({
      codeHash: digest(config, "login-code", code), openId, appId: config.appId, expiresAt: new Date(now.getTime() + ttl),
    }).onConflictDoNothing().returning({ hash: wechatLoginCode.codeHash });
    if (created) return `插件站验证码：${code}。可用于登录或绑定微信，5 分钟内有效，请在你打开的插件站输入，请勿转发。`;
  }
  throw new CommunityError(503, "UNAVAILABLE");
}

async function redeemLoginCode(tx: Tx, config: ChallengeConfig, key: string, code: string, now: Date) {
  // A six-digit bearer code has no public account identifier. Limit misses
  // across the entire account as well as per browser, including fresh cookies.
  const globalBudget = "otp-misses:" + config.appId;
  if (!await allow(tx, "otp-check:" + key, 5, ttl, now) || !await allow(tx, globalBudget, 15, ttl, now)) {
    return { error: throttled(ttl / 1000) };
  }
  const hash = digest(config, "login-code", code);
  const [candidate] = await tx.select({ openId: wechatLoginCode.openId }).from(wechatLoginCode)
    .where(and(eq(wechatLoginCode.codeHash, hash), gt(wechatLoginCode.expiresAt, now)));
  if (candidate?.openId) {
    await lockIdentity(tx, config, candidate.openId);
    const [used] = await tx.update(wechatLoginCode).set({ openId: null }).where(and(
      eq(wechatLoginCode.codeHash, hash), eq(wechatLoginCode.openId, candidate.openId), gt(wechatLoginCode.expiresAt, sql`clock_timestamp()`),
    )).returning({ hash: wechatLoginCode.codeHash });
    if (used) {
      await tx.update(wechatLimit).set({ count: sql`${wechatLimit.count} - 1` }).where(eq(wechatLimit.key, globalBudget));
      return { openId: candidate.openId };
    }
  }
  return { error: new CommunityError(400, "WECHAT_LOGIN_CODE_INVALID") };
}

export async function completeChallenge<T>(config: ChallengeConfig, proof: BrowserProof, id: string, current: BrowserSession | null,
  confirmation: string | undefined, createSession: (tx: Tx, member: typeof user.$inferSelect) => Promise<T>, verificationCode?: string) {
  const now = new Date();
  const result = await database().transaction(async tx => {
    const record = await owned(tx, config, proof, id, now);
    assertOwner(record, current);
    let openId = record.openId;
    if (verificationCode !== undefined) {
      if (record.purpose === "github" || record.status !== "pending" || record.phraseHash) throw missing();
      const redeemed = await redeemLoginCode(tx, config, proof.key, verificationCode, now);
      if (redeemed.error) return { error: redeemed.error };
      openId = redeemed.openId;
    } else if (record.status !== "confirmed" || record.purpose === "github") throw missing();
    if (!openId) throw missing();
    if (verificationCode === undefined) await lockIdentity(tx, config, openId);
    const failed = (error: CommunityError) => ({ error });
    if (record.purpose === "link") {
      await freshSession(tx, current, now);
      if (verificationCode === undefined) {
        if (!await allow(tx, "bind:" + record.id, 5, ttl, now)) return failed(throttled(300));
        if (!confirmation || digest(config, "confirmation", confirmation) !== record.confirmationHash) {
          return failed(new CommunityError(400, "WECHAT_CONFIRMATION_INVALID"));
        }
      }
      const linked = await tx.insert(wechatIdentity).values({ appId: config.appId, openId, userId: current!.userId })
        .onConflictDoNothing().returning({ userId: wechatIdentity.userId });
      if (!linked.length) {
        await close(tx, record, "consumed");
        return failed(new CommunityError(409, "IDENTITY_ALREADY_LINKED"));
      }
      await close(tx, record, "consumed");
      return { destination: record.destination };
    }
    const [existing] = await tx.select({ member: user }).from(wechatIdentity).innerJoin(user, eq(user.id, wechatIdentity.userId))
      .where(and(eq(wechatIdentity.appId, config.appId), eq(wechatIdentity.openId, openId)));
    let member = existing?.member;
    if (!member) {
      const id = randomUUID();
      const { name } = defaultWechatProfile(id);
      [member] = await tx.insert(user).values({ id, name, email: randomUUID() + wechatAccountEmailSuffix }).returning();
      await tx.insert(wechatIdentity).values({ appId: config.appId, openId, userId: member.id });
    }
    // Completing a WeChat login signs a session. Lock the account row before
    // the session insert so a concurrent suspension either wins (and this
    // request is refused) or waits and deletes the session it just issued.
    await lockActiveUser(tx, member.id);
    const authenticated = await createSession(tx, member);
    await close(tx, record, "consumed");
    await bump(tx, proof.key, now);
    return { destination: record.destination, authenticated };
  });
  if ("error" in result) throw result.error;
  return result;
}

export async function processDelivery(config: ChallengeConfig, eventKey: string, openId: string,
  command: ReturnType<typeof parseCommand> | "issue-code", defaultReply: WechatReply | undefined, prepare: (reply?: WechatReply) => string) {
  const now = new Date();
  return database().transaction(async tx => {
    await tx.execute(sql`set local statement_timeout = '900ms'`);
    await tx.execute(sql`set local lock_timeout = '600ms'`);
    const key = digest(config, "delivery", eventKey);
    const [created] = await tx.insert(wechatDelivery).values({ key }).onConflictDoNothing().returning({ key: wechatDelivery.key });
    if (!created) {
      const [cached] = await tx.select({ reply: wechatDelivery.reply }).from(wechatDelivery).where(eq(wechatDelivery.key, key));
      return cached.reply ?? "success";
    }
    let reply = defaultReply;
    if (command === "issue-code") {
      const instruction = await issueLoginCode(tx, config, openId, now);
      reply = typeof defaultReply === "string" && defaultReply ? defaultReply + "\n\n" + instruction : instruction;
    } else if (command) {
      if (!command.bare) reply = "口令无效或已过期，请回到网页重新获取。";
      if (await allow(tx, "sender:" + digest(config, "sender", openId), 10, recent, now)) {
        const phraseHash = digest(config, "phrase", command.phrase);
        // Read the browser key first, then lock in the same order as web requests.
        const [candidate] = await tx.select({ browserKey: wechatChallenge.browserKey, ownerId: wechatChallenge.ownerId })
          .from(wechatChallenge).where(and(
          eq(wechatChallenge.appId, config.appId), eq(wechatChallenge.phraseHash, phraseHash),
          eq(wechatChallenge.purpose, command.purpose), eq(wechatChallenge.status, "pending"), gt(wechatChallenge.expiresAt, now),
        ));
        let ownerActive = true;
        if (candidate?.ownerId) {
          const [owner] = await tx.select({ status: user.status }).from(user)
            .where(eq(user.id, candidate.ownerId)).limit(1);
          ownerActive = owner?.status === "active";
        }
        if (candidate && ownerActive) {
          const [browser] = await tx.select().from(wechatBrowser).where(eq(wechatBrowser.key, candidate.browserKey)).for("update");
          const confirmation = command.purpose === "link" ? phrase() : null;
          const [matched] = browser ? await tx.update(wechatChallenge).set({
            status: "confirmed", openId, confirmationHash: confirmation ? digest(config, "confirmation", confirmation) : null,
          }).where(and(
            eq(wechatChallenge.appId, config.appId), eq(wechatChallenge.phraseHash, phraseHash), eq(wechatChallenge.purpose, command.purpose),
            eq(wechatChallenge.browserKey, candidate.browserKey), eq(wechatChallenge.generation, browser.generation),
            eq(wechatChallenge.status, "pending"), gt(wechatChallenge.expiresAt, now),
          )).returning({ id: wechatChallenge.id }) : [];
          if (matched) reply = confirmation
            ? "绑定确认码：" + confirmation + "。请在原网页输入并确认。"
            : "已确认登录，请返回发起登录的网页。";
        }
      }
    }
    const encrypted = prepare(reply);
    await tx.update(wechatDelivery).set({ reply: encrypted }).where(eq(wechatDelivery.key, key));
    return encrypted;
  });
}

export async function githubLinkProof(config: ChallengeConfig, proof: BrowserProof, id: string, current: BrowserSession | null) {
  return database().transaction(async tx => {
    const now = new Date();
    const record = await owned(tx, config, proof, id, now);
    if (record.purpose !== "github" || record.status !== "pending" || !record.pkceVerifier) throw missing();
    assertOwner(record, current);
    await freshSession(tx, current, now);
    return record.pkceVerifier;
  });
}

export async function finishGithubLink(config: ChallengeConfig, proof: BrowserProof, id: string, current: BrowserSession | null,
  githubId?: string) {
  const inserted = await database().transaction(async tx => {
    const now = new Date();
    const record = await owned(tx, config, proof, id, now);
    if (record.purpose !== "github" || record.status !== "pending") throw missing();
    assertOwner(record, current);
    await freshSession(tx, current, now);
    await close(tx, record, githubId ? "consumed" : "cancelled");
    if (!githubId) return true;
    const result = await tx.insert(account).values({ providerId: "github", accountId: githubId, userId: current!.userId })
      .onConflictDoNothing().returning({ id: account.id });
    return result.length === 1;
  });
  if (!inserted) throw new CommunityError(409, "IDENTITY_ALREADY_LINKED");
}

export async function loginMethods(appId: string | undefined, userId: string) {
  const [github, wechat] = await Promise.all([
    database().select({ id: account.id }).from(account).where(and(eq(account.providerId, "github"), eq(account.userId, userId))).limit(1),
    database().select({ appId: wechatIdentity.appId }).from(wechatIdentity).where(and(
      eq(wechatIdentity.userId, userId), appId ? eq(wechatIdentity.appId, appId) : undefined,
    )).limit(1),
  ]);
  return { github: Boolean(github.length), wechat: Boolean(wechat.length) };
}
