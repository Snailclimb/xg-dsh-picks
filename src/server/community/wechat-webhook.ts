import { wechatLoginConfig, wechatWebhookConfig, type WechatReplies } from "./wechat-config";
import { decrypt, encryptedReply, message, readXml, validateSignature, WechatProtocolError, xmlFields } from "./wechat-protocol";
import { parseCommand, processDelivery } from "./wechat-store";

function text(body: string, status = 200, xml = false) {
  return new Response(body, { status, headers: {
    "Content-Type": (xml ? "application/xml" : "text/plain") + "; charset=utf-8",
    "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
  } });
}

function passiveReply(replies: WechatReplies, event: ReturnType<typeof message>, images?: ReadonlyMap<string, string>) {
  if (event.type === "event") return event.event === "subscribe" ? replies.welcome : undefined;
  if (event.type !== "text") return replies.fallback;
  const content = event.content.trim();
  const exact = replies.keywords.find(rule => rule.mode === "exact" && content === rule.keyword);
  if (exact) {
    const imageMediaId = images?.get(content);
    return imageMediaId ? { imageMediaId } : exact.reply;
  }
  return replies.keywords.find(rule => rule.mode === "contains" && content.includes(rule.keyword))?.reply
    ?? replies.fallback;
}

export async function verifyWechatWebhook(request: Request) {
  const config = wechatWebhookConfig();
  if (!config) return text("", 404);
  try {
    const params = new URL(request.url).searchParams;
    const encrypted = params.get("echostr");
    if (!encrypted || encrypted.length > 2048 || params.getAll("echostr").length !== 1) return text("", 403);
    if (params.has("msg_signature")) {
      validateSignature(params, config, encrypted);
      return text(decrypt(config, encrypted));
    }
    // Official-account URL setup also uses the plain echostr challenge. POST
    // deliveries below always require the authenticated encrypted envelope.
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(encrypted)) return text("", 403);
    validateSignature(params, config, null);
    return text(encrypted);
  } catch {
    return text("", 403);
  }
}

export async function receiveWechatWebhook(request: Request) {
  const config = wechatWebhookConfig();
  if (!config) return text("", 404);
  try {
    const query = new URL(request.url).searchParams;
    const encrypted = xmlFields(await readXml(request)).get("Encrypt");
    if (!encrypted) return text("", 403);
    validateSignature(query, config, encrypted);
    const event = message(xmlFields(decrypt(config, encrypted)));
    const subscribed = event.type === "event" && event.event === "subscribe";
    const requested = event.type === "text" && /^(验证码|登录)$/.test(event.content.trim());
    const issueCode = (subscribed || requested) && Boolean(wechatLoginConfig());
    const command = issueCode ? "issue-code" : event.type === "text" ? parseCommand(event.content) : undefined;
    const reserved = event.type === "text" && /^(?:登录|绑定)(?:\s|$)/.test(event.content.trim());
    const fallback = issueCode && requested ? undefined : reserved ? "请按网页提示发送完整口令。"
      : passiveReply(config.replies, event, command || requested ? undefined : config.keywordImages);
    const reply = await processDelivery(config, event.key, event.from, command, fallback,
      result => encryptedReply(config, event.from, event.to, result));
    return text(reply, 200, reply !== "success");
  } catch (error) {
    return text("", error instanceof WechatProtocolError ? 403 : 503);
  }
}
