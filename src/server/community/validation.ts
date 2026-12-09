import { z } from "zod";
import { communityText, validCommunityText, type PublicProfile } from "../../lib/community";
import { isAvatarPreset, normalizeProfileName, validProfileName, type AvatarPreset } from "../../lib/profile";
import { defaultWechatProfile, wechatAccountEmailSuffix } from "./wechat-profile";

export const uuid = z.uuid();
// Older clients still send used: true. The handler only persists the score.
export const ratingInput = z.strictObject({ value: z.number().int().min(1).max(5), used: z.literal(true).optional() });
const commentFields = {
  body: z.string().max(4000).transform(communityText).refine(validCommunityText),
  experience: z.enum(["used", "unused"]).nullable().default(null),
};
export const commentInput = z.strictObject({ ...commentFields, replyToId: uuid.optional() });
export const editInput = z.strictObject({ ...commentFields, revision: z.number().int().min(1).max(2147483646) });
export const reportInput = z.strictObject({ reason: z.enum(["spam", "abuse", "off_topic", "other"]) });
export const profileInput = z.strictObject({
  name: z.string().max(200).transform(normalizeProfileName).refine(validProfileName).optional(),
  avatarPreset: z.custom<AvatarPreset>(isAvatarPreset).nullable().optional(),
}).refine(input => input.name !== undefined || input.avatarPreset !== undefined);

export function publicProfile(row: {
  id: string; email: string;
  image?: string | null; githubName?: string | null; approvedNickname?: string | null; profileAvatar?: string | null;
}): PublicProfile {
  const defaults = defaultWechatProfile(row.id);
  const wechat = row.email.endsWith(wechatAccountEmailSuffix);
  const image = avatarUrl(row.image);
  const legacyWechatName = wechat && !image && row.githubName === "公众号用户";
  const providerName = legacyWechatName ? undefined : row.githubName?.trim();
  return {
    name: row.approvedNickname ?? (providerName || defaults.name),
    image: image ?? (wechat ? defaults.image : null),
    ...(isAvatarPreset(row.profileAvatar) && { avatarPreset: row.profileAvatar }),
  };
}

export type Cursor = { createdAt: Date; id: string };
const cursorValue = z.strictObject({ createdAt: z.iso.datetime(), id: uuid });

export function readCursor(encoded: string | null): Cursor | undefined {
  if (encoded === null) return undefined;
  if (!/^[a-zA-Z0-9_-]{1,160}$/.test(encoded)) throw new Error("Invalid cursor");
  const value = cursorValue.parse(JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")));
  return { createdAt: new Date(value.createdAt), id: value.id };
}

export function writeCursor(cursor: Cursor) {
  return Buffer.from(JSON.stringify({ createdAt: cursor.createdAt, id: cursor.id })).toString("base64url");
}

const activityCursor = z.strictObject({ at: z.iso.datetime(), id: z.string().min(1).max(120).regex(/^[a-z0-9-]+$/) });
export type ActivityCursor = z.infer<typeof activityCursor>;

export function readActivityCursor(encoded: string | null, comment: boolean): ActivityCursor | undefined {
  if (encoded === null) return undefined;
  if (!/^[a-zA-Z0-9_-]{1,260}$/.test(encoded)) throw new Error("Invalid cursor");
  const cursor = activityCursor.parse(JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")));
  if (comment) uuid.parse(cursor.id);
  return cursor;
}

export function writeActivityCursor(cursor: ActivityCursor) {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

export function avatarUrl(raw?: string | null) {
  if (!raw || raw.length > 500) return null;
  try {
    const url = new URL(raw);
    return url.origin === "https://avatars.githubusercontent.com" && !url.username && !url.password &&
      /^\/u\/\d+$/.test(url.pathname) ? url.href : null;
  } catch {
    return null;
  }
}
