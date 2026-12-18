import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";

type CryptoConfig = { appId: string; aesKey: Buffer; token: string };
export class WechatProtocolError extends Error {}

function invalid(): never {
  throw new WechatProtocolError("Invalid WeChat message");
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

export function signature(token: string, timestamp: string, nonce: string, encrypted: string) {
  return createHash("sha1").update([token, timestamp, nonce, encrypted].sort().join("")).digest("hex");
}

export function validateSignature(query: URLSearchParams, config: CryptoConfig, encrypted: string | null, now = Date.now()) {
  const field = encrypted === null ? "signature" : "msg_signature";
  const timestamp = query.get("timestamp") ?? "";
  const nonce = query.get("nonce") ?? "";
  const provided = query.get(field) ?? "";
  if (["timestamp", "nonce", field].some(k => query.getAll(k).length !== 1) ||
      !/^\d{10}$/.test(timestamp) || Math.abs(Number(timestamp) * 1000 - now) > 300_000 ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(nonce) || !/^[a-f0-9]{40}$/.test(provided)) invalid();
  if (!timingSafeEqual(Buffer.from(signature(config.token, timestamp, nonce, encrypted ?? "")), Buffer.from(provided))) invalid();
}

export function decrypt(config: CryptoConfig, encrypted: string) {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encrypted) || encrypted.length % 4) invalid();
  const ciphertext = Buffer.from(encrypted, "base64");
  if (ciphertext.length < 32 || ciphertext.length % 32 || ciphertext.toString("base64") !== encrypted) invalid();
  const decipher = createDecipheriv("aes-256-cbc", config.aesKey, config.aesKey.subarray(0, 16));
  decipher.setAutoPadding(false);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const padding = plain[plain.length - 1];
  if (padding < 1 || padding > 32 || !plain.subarray(-padding).every(byte => byte === padding)) invalid();
  const length = plain.readUInt32BE(16);
  const dataEnd = 20 + length;
  const appId = Buffer.from(config.appId);
  if (dataEnd + appId.length !== plain.length - padding ||
      !timingSafeEqual(appId, plain.subarray(dataEnd, plain.length - padding))) invalid();
  try { return utf8.decode(plain.subarray(20, dataEnd)); } catch { return invalid(); }
}

export function encrypt(config: CryptoConfig, value: string) {
  const content = Buffer.from(value);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(content.length);
  const plain = Buffer.concat([randomBytes(16), length, content, Buffer.from(config.appId)]);
  const padding = 32 - plain.length % 32;
  const cipher = createCipheriv("aes-256-cbc", config.aesKey, config.aesKey.subarray(0, 16));
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.alloc(padding, padding)])), cipher.final()]).toString("base64");
}

export function xmlFields(input: string) {
  const root = /^\s*<xml>([\s\S]*)<\/xml>\s*$/.exec(input);
  if (!root || input.length > 32768) invalid();
  const codes: Record<string, string> = { "amp": "&", "lt": "<", "gt": ">", "quot": '"', "apos": "'" };
  const fields = new Map<string, string>();
  const text = root[1];
  const tag = /\s*<([A-Za-z][A-Za-z0-9_]{0,39})>(?:<!\[CDATA\[([\s\S]*?)\]\]>|([^<]*))<\/\1>/y;
  let offset = 0;
  while (offset < text.length && /\S/.test(text.slice(offset))) {
    tag.lastIndex = offset;
    const match = tag.exec(text);
    if (!match || fields.size >= 40 || fields.has(match[1])) invalid();
    const value = match[2] ?? match[3].replace(/&(?:amp|lt|gt|quot|apos);|&/g, entity => {
      if (entity === "&") invalid();
      return codes[entity.slice(1, -1)];
    });
    fields.set(match[1], value);
    offset = tag.lastIndex;
  }
  return fields;
}

function field(name: string, value: string | number) {
  return "<" + name + "><![CDATA[" + String(value).replaceAll("]]>", "]]]]><![CDATA[>") + "]]></" + name + ">";
}

export function message(fields: Map<string, string>, now = Date.now()) {
  const from = fields.get("FromUserName") ?? "";
  const to = fields.get("ToUserName") ?? "";
  const type = fields.get("MsgType") ?? "";
  const created = fields.get("CreateTime") ?? "";
  const id = fields.get("MsgId") ?? "";
  const event = fields.get("Event") ?? "";
  const content = fields.get("Content") ?? "";
  if (!/^[\w-]{1,128}$/.test(from) || !/^[\w-]{1,128}$/.test(to) || !/^[a-z_]{1,32}$/.test(type)
      || !/^\d{10}$/.test(created) || Math.abs(Number(created) * 1000 - now) > 300_000 ||
      (type !== "event" && !/^\d{1,25}$/.test(id)) || content.length > 2000) invalid();
  // WeChat supplies MsgId for ordinary messages. Events instead use their canonical business fields.
  const key = type === "event" ? JSON.stringify([from, to, created, event, fields.get("EventKey"), fields.get("Ticket")]) : "message:" + id;
  return { from, to, type, event, content, key };
}

export type WechatReply = string | { imageMediaId: string };

export function encryptedReply(config: CryptoConfig, recipient: string, sender: string, reply: WechatReply | undefined) {
  if (!reply) return "success";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(12).toString("hex");
  const body = typeof reply === "string"
    ? field("MsgType", "text") + field("Content", reply)
    : field("MsgType", "image") + "<Image>" + field("MediaId", reply.imageMediaId) + "</Image>";
  const plain = "<xml>" + field("ToUserName", recipient) + field("FromUserName", sender) +
    field("CreateTime", timestamp) + body + "</xml>";
  const ciphertext = encrypt(config, plain);
  return "<xml>" + field("Encrypt", ciphertext) + field("MsgSignature", signature(config.token, timestamp, nonce, ciphertext)) +
    "<TimeStamp>" + timestamp + "</TimeStamp>" + field("Nonce", nonce) + "</xml>";
}

export async function readXml(request: Request) {
  const limit = 32_768;
  if (Number(request.headers.get("content-length")) > limit || !request.body) invalid();
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  // Reserve time for signature verification and the database before WeChat's deadline.
  let timedOut = false;
  const deadline = setTimeout(() => {
    timedOut = true;
    void reader.cancel().catch(() => {});
  }, 900);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        invalid();
      }
      parts.push(value);
    }
    if (timedOut) invalid();
    try { return utf8.decode(Buffer.concat(parts)); } catch { return invalid(); }
  } finally {
    clearTimeout(deadline);
    reader.releaseLock();
  }
}
