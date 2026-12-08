"use client";

import { useRef, useState } from "react";
import Image from "next/image";
import Blocks from "kubai-icons-react/icons/blocks";
import type { Category } from "@/data/catalog-types";
import { pluginMedia } from "@/data/plugin-media";
import { categoryIcons, defaultCategoryIcon } from "./icons";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "./ui/dialog";
import { Button } from "./ui/button";

type Cover = { id: string; name: string; category?: Category };

export function PluginCover({ id, name, category, variant = "thumb" }: Cover & { variant?: "thumb" | "full" }) {
  const [failed, setFailed] = useState<string>();
  const media = pluginMedia(id);
  const source = variant === "thumb" ? media?.thumbnail : media?.path;
  const Icon = category ? (Object.hasOwn(categoryIcons, category) ? categoryIcons[category as keyof typeof categoryIcons] : defaultCategoryIcon) : Blocks;
  return <div className="plugin-cover" data-category={category}>
    {media && source && failed !== source ? <Image
      src={source} alt={media.alt} width={media.width} height={media.height}
      sizes="(max-width: 767px) calc(100vw - 40px), 380px"
      unoptimized loading="lazy" onError={() => setFailed(source)}
    /> : <div className="cover-fallback" aria-hidden="true">
      <Icon size={44} variant="soft" trigger="none" />
      <span>{name}</span>
    </div>}
  </div>;
}

export function PluginMediaPanel(plugin: Cover) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const media = pluginMedia(plugin.id);
  // Identity icons cover plugins without an illustration; there is no
  // default-cover dialog to open.
  if (!media) return null;
  return <section className="plugin-media-panel" aria-label="插件图片">
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button ref={trigger} className="plugin-media-trigger" variant="ghost" aria-label="放大功能示意">
          <PluginCover {...plugin} variant="thumb" />
        </Button>
      </DialogTrigger>
      <DialogContent className="plugin-media-dialog" onCloseAutoFocus={event => {
        event.preventDefault();
        trigger.current?.focus({ preventScroll: true });
      }}>
        <DialogTitle>{plugin.name}</DialogTitle>
        <DialogDescription>功能示意。 {media.caption}</DialogDescription>
        <PluginCover {...plugin} variant="full" />
      </DialogContent>
    </Dialog>
    <p className="plugin-media-label">{media.type}</p>
  </section>;
}

export function PluginImagePreview({ src, name }: { src: string; name: string }) {
  const alt = name + " 代表图";
  return <Dialog>
    <DialogTrigger asChild>
      <button type="button" className="plugin-intro-zoom" aria-label={`放大 ${alt}`}>
        {/* eslint-disable-next-line @next/next/no-img-element -- Preserve the original OSS image and aspect ratio. */}
        <img className="plugin-intro-image" src={src} alt={alt} loading="lazy" decoding="async" />
      </button>
    </DialogTrigger>
    <DialogContent className="plugin-image-dialog" aria-describedby={undefined}>
      <DialogTitle>{alt}</DialogTitle>
      {/* eslint-disable-next-line @next/next/no-img-element -- Show the original image in the dialog. */}
      <img src={src} alt={alt} />
    </DialogContent>
  </Dialog>;
}
