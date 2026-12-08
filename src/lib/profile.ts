export const legacyAvatarPresets = {
  bot: "机器人",
  cat: "猫咪",
  coffee: "咖啡",
  leaf: "绿叶",
  moon: "月亮",
  rocket: "火箭",
  sun: "太阳",
  terminal: "终端",
} as const;

export const dicebearCharacters = {
  antenna: { label: "天线怪", color: "teal" },
  bunny: { label: "粉耳怪", color: "emerald" },
  sprout: { label: "小盆栽", color: "rose" },
  smiley: { label: "笑脸", color: "emerald" },
  unicorn: { label: "独角怪", color: "rose" },
  cactus: { label: "小仙人掌", color: "emerald" },
  bean: { label: "豆芽", color: "teal" },
  rosy: { label: "红脸蛋", color: "teal" },
  catears: { label: "猫耳怪", color: "lavender" },
  tulip: { label: "郁金香", color: "mint" },
  hexie: { label: "六角仔", color: "sky" },
} as const;

export const dicebearExpressions = {
  original: "原版",
  happy: "开心",
  surprised: "惊讶",
  wink: "眨眼",
  sleepy: "犯困",
} as const;
export const dicebearColors = {
  teal: { label: "蓝绿", hex: "#0f766e" },
  emerald: { label: "翡翠绿", hex: "#047857" },
  rose: { label: "玫红", hex: "#be185d" },
  sky: { label: "浅蓝", hex: "#bae6fd" },
  lavender: { label: "淡紫", hex: "#ddd6fe" },
  peach: { label: "蜜桃", hex: "#fed7aa" },
  pink: { label: "樱粉", hex: "#fbcfe8" },
  mint: { label: "薄荷", hex: "#bbf7d0" },
  lemon: { label: "柠黄", hex: "#fef08a" },
  cobalt: { label: "钴蓝", hex: "#1d4ed8" },
  violet: { label: "深紫", hex: "#6d28d9" },
  slate: { label: "暮灰", hex: "#334155" },
} as const;

type DicebearCharacter = keyof typeof dicebearCharacters;
export type CustomAvatar = {
  character: DicebearCharacter;
  expression: keyof typeof dicebearExpressions;
  color: keyof typeof dicebearColors;
};
type CustomAvatarPreset = `dicebear1:${DicebearCharacter}:${CustomAvatar["expression"]}:${CustomAvatar["color"]}`;
export type AvatarPreset = keyof typeof legacyAvatarPresets | DicebearCharacter | CustomAvatarPreset;
export type ProfileUpdate = { name?: string; avatarPreset?: AvatarPreset | null };
export const profileNameLimit = 24;

export function isDicebearCharacter(value: unknown): value is DicebearCharacter {
  return typeof value === "string" && Object.hasOwn(dicebearCharacters, value);
}

export function readCustomAvatar(value: unknown): CustomAvatar | undefined {
  if (typeof value !== "string" || !value.startsWith("dicebear1:") || value.length > 40) return;
  const [, character, expression, color, extra] = value.split(":");
  if (extra !== undefined || !isDicebearCharacter(character) ||
      !Object.hasOwn(dicebearExpressions, expression) || !Object.hasOwn(dicebearColors, color)) return;
  return { character, expression: expression as CustomAvatar["expression"], color: color as CustomAvatar["color"] };
}

export function customAvatarPreset({ character, expression, color }: CustomAvatar): CustomAvatarPreset {
  return `dicebear1:${character}:${expression}:${color}`;
}

export function dicebearAvatar(value: unknown): CustomAvatar | undefined {
  return isDicebearCharacter(value)
    ? { character: value, expression: "original", color: dicebearCharacters[value].color }
    : readCustomAvatar(value);
}

export function isAvatarPreset(value: unknown): value is AvatarPreset {
  return typeof value === "string" && (
    Object.hasOwn(legacyAvatarPresets, value) || isDicebearCharacter(value) || Boolean(readCustomAvatar(value))
  );
}

export function normalizeProfileName(name: string) {
  return name.trim().normalize("NFC");
}

export function validProfileName(name: string) {
  return name.length >= 1 && name.length <= profileNameLimit &&
    !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202A-\u202E\u2066-\u2069]/u.test(name);
}

type EditableProfile = { name: string; avatarPreset?: AvatarPreset };

export function profileChanges(current: EditableProfile, draft: EditableProfile): ProfileUpdate | null {
  const changes: ProfileUpdate = {};
  if (draft.name !== current.name) {
    const name = normalizeProfileName(draft.name);
    if (!validProfileName(name)) return null;
    if (name !== current.name) changes.name = name;
  }
  if (draft.avatarPreset !== current.avatarPreset) changes.avatarPreset = draft.avatarPreset ?? null;
  return changes;
}
