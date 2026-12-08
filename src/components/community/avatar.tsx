"use client";

import { useState } from "react";
import Bot from "kubai-icons-react/icons/bot";
import Cat from "kubai-icons-react/icons/cat";
import Coffee from "kubai-icons-react/icons/coffee";
import Leaf from "kubai-icons-react/icons/leaf";
import Moon from "kubai-icons-react/icons/moon";
import Rocket from "kubai-icons-react/icons/rocket";
import Sun from "kubai-icons-react/icons/sun";
import Terminal from "kubai-icons-react/icons/terminal";
import type { PublicProfile } from "@/lib/community";
import { dicebearAvatar, dicebearColors } from "@/lib/profile";

const icons = { bot: Bot, cat: Cat, coffee: Coffee, leaf: Leaf, moon: Moon, rocket: Rocket, sun: Sun, terminal: Terminal };

export function Avatar({ name, image, avatarPreset }: PublicProfile) {
  const [failed, setFailed] = useState<string>();
  const dicebear = dicebearAvatar(avatarPreset);
  const localImage = dicebear && `/community-avatars/${dicebear.character}-${dicebear.expression}.svg`;
  if (dicebear && localImage && failed !== localImage) {
    // The small local SVG is already sized by the avatar's CSS.
    // eslint-disable-next-line @next/next/no-img-element
    return <img className="community-avatar" data-avatar-preset={avatarPreset} src={localImage} width={32} height={32}
      alt="" style={{ backgroundColor: dicebearColors[dicebear.color].hex }} onError={() => setFailed(localImage)} />;
  }
  if (avatarPreset && Object.hasOwn(icons, avatarPreset)) {
    const Icon = icons[avatarPreset as keyof typeof icons];
    return <span className="community-avatar" data-avatar-preset={avatarPreset} aria-hidden="true">
      <Icon size={20} variant="soft" trigger="none" />
    </span>;
  }
  if (image && failed !== image) {
    // The server supplies a local default or an allowlisted GitHub avatar.
    // eslint-disable-next-line @next/next/no-img-element
    return <img className="community-avatar" src={image} width={32} height={32} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(image)} />;
  }
  return <span className="community-avatar" aria-hidden="true">{Array.from(name.trim())[0] || "G"}</span>;
}
