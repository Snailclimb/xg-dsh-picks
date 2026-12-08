import { normalizeProfileName, type dicebearCharacters } from "./profile";

const styles = ["CUTE", "ENGLISH", "FUNNY"] as const;
export type NicknameStyle = typeof styles[number];
type WordLists = Record<NicknameStyle, readonly string[]>;
type AvatarWords = WordLists & { character: keyof typeof dicebearCharacters };

const prefixes = {
  CUTE: [
    "薄荷", "奶油", "晴天", "晚风", "月光", "草莓", "松饼", "橘子", "蜂蜜", "蜜桃",
    "雪花", "云朵", "青柠", "布丁", "抹茶", "海盐", "燕麦", "糖霜", "桂花", "软糖",
  ],
  ENGLISH: [
    "Mint", "Pixel", "Sunny", "Cloud", "Lunar", "Maple", "Honey", "Peach", "Clover", "Amber",
    "Coral", "Nova", "Dawn", "Misty", "Cosmic", "Cozy", "Dewy", "Silver", "Cocoa", "Indigo",
  ],
  FUNNY: [
    "正在摸鱼的", "忘了保存的", "自带弹幕的", "临时顶班的", "假装在线的",
    "开会走神的", "刚充满电的", "下班准点的", "加载到一半的", "又点错了的",
    "躲雨失败的", "自带板凳的", "正在读条的", "只会回车的", "按了撤销的",
    "想再睡会儿的", "被闹钟叫醒的", "开了省电模式的", "刚找到信号的", "走错片场的",
  ],
} satisfies WordLists;

// Keep the avatar order stable so existing accounts keep their assigned image.
const avatars: readonly AvatarWords[] = [
  {
    character: "antenna",
    CUTE: ["小天线", "信号怪", "小雷达"],
    ENGLISH: ["Antenna", "Radar", "Beacon"],
    FUNNY: ["天线君", "信号塔", "雷达仔"],
  },
  {
    character: "bunny",
    CUTE: ["兔兔", "长耳兔", "小兔子"],
    ENGLISH: ["Bunny", "Rabbit", "Hopper"],
    FUNNY: ["兔同事", "兔队长", "长耳朵"],
  },
  {
    character: "cactus",
    CUTE: ["小仙人掌", "刺团子", "仙人球"],
    ENGLISH: ["Cactus", "Prickle", "Succulent"],
    FUNNY: ["仙人掌", "刺球君", "带刺盆栽"],
  },
  {
    character: "smiley",
    CUTE: ["小笑脸", "微笑怪", "笑脸团"],
    ENGLISH: ["Smiley", "Grin", "Dimple"],
    FUNNY: ["笑脸怪", "表情包", "微笑值班员"],
  },
  {
    character: "sprout",
    CUTE: ["小盆栽", "嫩芽", "叶芽"],
    ENGLISH: ["Sprout", "Bud", "Seedling"],
    FUNNY: ["盆栽同事", "小绿苗", "发芽选手"],
  },
  {
    character: "tulip",
    CUTE: ["郁金香", "小花苞", "郁金香芽"],
    ENGLISH: ["Tulip", "Petal", "Bloom"],
    FUNNY: ["郁金香", "花苞队长", "花盆邻居"],
  },
];

export function generateProfileNickname(
  indexes: { avatar: number; style: number; prefix: number; subject: number },
  { style, omit }: { style?: NicknameStyle; omit?: string } = {},
) {
  const avatar = avatars[indexes.avatar % avatars.length];
  const nicknameStyle = style ?? styles[indexes.style % styles.length];
  const prefixWords = prefixes[nicknameStyle];
  const subjectWords = avatar[nicknameStyle];
  const prefixIndex = indexes.prefix % prefixWords.length;
  const subject = subjectWords[indexes.subject % subjectWords.length];
  const name = prefixWords[prefixIndex] + subject;
  return {
    name: name === omit ? prefixWords[(prefixIndex + 1) % prefixWords.length] + subject : name,
    character: avatar.character,
  };
}

export function randomProfileNickname(currentName: string) {
  const [avatar, style, prefix, subject] = crypto.getRandomValues(new Uint16Array(4));
  return generateProfileNickname({ avatar, style, prefix, subject }, { omit: normalizeProfileName(currentName) }).name;
}
