import { statSync } from "node:fs";
import { join } from "node:path";
import { authConfigured, githubCredentials } from "./config";
import { z } from "zod";

const configuration = z.strictObject({
  welcome: z.string().max(500).optional(),
  fallback: z.string().max(500).optional(),
  keywords: z.array(z.strictObject({
    mode: z.enum(["exact", "contains"]),
    keyword: z.string().trim().min(1).max(100),
    reply: z.string().min(1).max(500),
  })).max(200).default([]),
});
export type WechatReplies = z.infer<typeof configuration>;

// Keep optional image overrides separate so a broken mapping cannot disable login.
function keywordImages() {
  const images = new Map<string, string>();
  const raw = process.env.WECHAT_KEYWORD_IMAGES_JSON?.trim();
  if (!raw) return images;
  try {
    const values = JSON.parse(raw);
    if (values && typeof values === "object" && !Array.isArray(values)) {
      for (const [keyword, id] of Object.entries(values)) {
        if (typeof id === "string" && /^[A-Za-z0-9_-]{10,256}$/.test(id)) images.set(keyword, id);
      }
    }
  } catch {
    // Retain the existing text replies for invalid JSON.
  }
  return images;
}

export function wechatWebhookConfig() {
  const appId = process.env.WECHAT_APP_ID?.trim();
  const token = process.env.WECHAT_WEBHOOK_TOKEN?.trim();
  const encodingKey = process.env.WECHAT_ENCODING_AES_KEY?.trim();
  const hashKey = process.env.WECHAT_CHALLENGE_SECRET?.trim();
  if (!authConfigured() || !appId || !/^wx[a-f0-9]{16}$/i.test(appId) || !token || !/^[a-z0-9]{3,32}$/i.test(token)
    || !encodingKey || !/^[A-Za-z0-9+/]{43}$/.test(encodingKey) || !hashKey || !/^[a-f0-9]{64}$/i.test(hashKey)) return;
  const aesKey = Buffer.from(encodingKey + "=", "base64");
  // The final two Base64 padding bits do not contribute to the 32-byte AES key.
  if (aesKey.length !== 32) return;
  const raw = process.env.WECHAT_PASSIVE_REPLIES_JSON?.trim();
  let replies: WechatReplies;
  try { replies = configuration.parse(raw ? JSON.parse(raw) : {}); } catch { return; }
  return { appId, token, aesKey, hashKey: Buffer.from(hashKey, "hex"), replies, keywordImages: keywordImages() };
}

export function wechatLoginConfig() {
  if (process.env.WECHAT_LOGIN_ENABLED !== "1") return;
  const config = wechatWebhookConfig();
  const name = process.env.WECHAT_ACCOUNT_NAME?.trim();
  const qr = process.env.WECHAT_QR_PATH?.trim();
  if (!config || !name || name.length > 40 || !qr || !/^\/wechat\/[a-z0-9][a-z0-9-]*\.(png|webp)$/.test(qr)) return;
  try {
    const file = statSync(join(process.cwd(), "public", qr.slice(1)), { throwIfNoEntry: false });
    if (!file?.isFile() || !file.size) return;
  } catch {
    return;
  }
  return { ...config, name, qr };
}

export function loginProviders() {
  const wechat = wechatLoginConfig();
  return { github: Boolean(authConfigured() && githubCredentials()), wechat: wechat ? { name: wechat.name, qr: wechat.qr } : null };
}
