import { createHash } from "node:crypto";
import { generateProfileNickname, type NicknameStyle } from "../../lib/profile-nickname";

export const wechatAccountEmailSuffix = "@wechat.invalid";

export function defaultWechatProfile(userId: string, style?: NicknameStyle) {
  const digest = createHash("sha256").update(userId).digest();
  const { name, character } = generateProfileNickname({
    prefix: digest.readUInt16BE(0), avatar: digest[4], style: digest[5], subject: digest.readUInt16BE(6),
  }, { style });
  return { name, image: `/community-avatars/${character}-original.svg` };
}
