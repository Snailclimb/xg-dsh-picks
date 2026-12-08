"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Download from "kubai-icons-react/icons/download";
import LinkIcon from "kubai-icons-react/icons/link-2";
import Share from "kubai-icons-react/icons/share";
import { pluginMedia } from "@/data/plugin-media";
import { pluginHref } from "@/lib/plugin-links";
import { BrandLogo } from "./brand-logo";
import { PluginIcon } from "./plugin-icon";
import type { PluginIntroIdentity } from "./plugin-summary";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "./ui/dialog";
import { useCopy } from "./ui/use-copy";

export function PluginShare({ plugin, categoryLabel, publicOrigin }: {
  plugin: PluginIntroIdentity;
  categoryLabel?: string;
  publicOrigin?: string;
}) {
  const [url, setUrl] = useState("");
  return (
    <Dialog open={Boolean(url)} onOpenChange={(open) => {
      setUrl(open ? new URL(pluginHref(plugin.id), publicOrigin ?? window.location.origin).href : "");
    }}>
      <DialogTrigger asChild>
        <Button className="detail-share-action" variant="ghost">
          <Share size={17} variant="color" color="var(--teal-11)" trigger="parent" />分享
        </Button>
      </DialogTrigger>
      {url && <DialogContent className="plugin-share-dialog" aria-describedby={undefined}>
        <DialogTitle>分享插件</DialogTitle>
        <PluginShareCard plugin={plugin} categoryLabel={categoryLabel} url={url} />
      </DialogContent>}
    </Dialog>
  );
}

function PluginShareCard({ plugin, categoryLabel, url }: {
  plugin: PluginIntroIdentity;
  categoryLabel?: string;
  url: string;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [qr, setQr] = useState("");
  const [qrFailed, setQrFailed] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const { copy: copyLink, state: linkState, busy: linkBusy } = useCopy("已复制插件链接");
  const { copy: copyText, state: textState, busy: textBusy } = useCopy("已复制分享文案");
  const shortDescription = plugin.shortDescription?.trim();
  const summary = shortDescription || (plugin.summary.trim() || plugin.name).replace(/\s+/gu, " ");
  const excerpt = Array.from(summary);
  const caption = !shortDescription && excerpt.length > 64 ? excerpt.slice(0, 63).join("").trimEnd() + "…" : summary;
  const hasDistinctCaption = Boolean(caption) && caption !== plugin.name;
  const shareText = hasDistinctCaption
    ? `推荐 DeepSeek Harness 插件「${plugin.name}」：${caption} ${url}`
    : `推荐 DeepSeek Harness 插件「${plugin.name}」：${url}`;
  const previewSrc = plugin.introImageUrl
    ? `/api/plugins/${encodeURIComponent(plugin.id)}/share-image`
    : pluginMedia(plugin.id)?.path;
  const showPreview = Boolean(previewSrc) && !previewFailed;

  useEffect(() => {
    let active = true;
    void import("qrcode")
      .then(({ toDataURL }) => toDataURL(url, { width: 360, margin: 4 }))
      .then((data) => { if (active) setQr(data); })
      .catch(() => { if (active) setQrFailed(true); });
    return () => { active = false; };
  }, [url]);

  async function saveCard() {
    const card = cardRef.current;
    if (!card || !qr || saving) return;
    setSaving(true);
    setSaveFailed(false);
    try {
      const { toBlob } = await import("html-to-image");
      await document.fonts.ready;
      await Promise.allSettled(Array.from(card.querySelectorAll("img"), (image) => image.decode()));
      if (!card.isConnected) return;
      const width = card.offsetWidth;
      const blob = await toBlob(card, { width, pixelRatio: 1200 / width, skipFonts: true, style: { margin: "0" } });
      if (!card.isConnected) return;
      if (!blob) throw new Error("Missing share card image");
      const fileUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = fileUrl;
      link.download = `${plugin.id}-share.png`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(fileUrl), 30_000);
    } catch {
      setSaveFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div ref={cardRef} className={showPreview ? "plugin-share-card plugin-share-card--with-media" : "plugin-share-card"}>
        <div className="plugin-share-head">
          <div className="plugin-share-identity">
            <PluginIcon id={plugin.id} category={plugin.category} repositoryUrl={plugin.repositoryUrl} />
            <div><strong>{plugin.name}</strong><span>{plugin.author}</span></div>
          </div>
          {categoryLabel && <span className="plugin-share-category">{categoryLabel}</span>}
        </div>
        <p className={shortDescription ? "plugin-share-summary" : "plugin-share-summary plugin-share-summary--excerpt"}>{summary}</p>
        {showPreview && previewSrc && (
          <div className="plugin-share-media">
            {/* eslint-disable-next-line @next/next/no-img-element -- Same-origin preview for html-to-image export. */}
            <img
              src={previewSrc}
              alt={`${plugin.name} 示例图`}
              decoding="async"
              onError={() => setPreviewFailed(true)}
            />
          </div>
        )}
        <div className="plugin-share-footer">
          <div className="plugin-share-brand">
            <BrandLogo />
            <div>
              <strong>DeepSeek Harness 插件推荐</strong>
              <span>精选中文插件目录</span>
            </div>
          </div>
          <div className="plugin-share-qr">
            <div className="plugin-share-qr-frame">
              {qr ? <Image alt="插件详情页二维码" src={qr} width={64} height={64} unoptimized /> : <span aria-hidden="true" />}
            </div>
            <span>扫码查看详情</span>
          </div>
        </div>
      </div>
      <div className="plugin-share-caption-preview" aria-label="分享文案预览">
        <span>分享文案</span>
        <p>{shareText}</p>
      </div>
      <div className="plugin-share-actions">
        <Button variant="outline" disabled={linkBusy} waiting={linkState === "waiting"} onClick={() => { void copyLink(url); }}>
          <LinkIcon size={18} variant="color" color="var(--blue-11)" trigger="parent" />{linkState === "copied" ? "已复制链接" : "复制链接"}
        </Button>
        <Button variant="ghost" disabled={textBusy} waiting={textState === "waiting"} onClick={() => { void copyText(shareText); }}>
          {textState === "copied" ? "已复制文案" : "复制分享文案"}
        </Button>
        <Button disabled={!qr || saving} waiting={saving} onClick={() => { void saveCard(); }}>
          <Download size={18} variant="soft" trigger="parent" />保存卡片
        </Button>
      </div>
      {(linkState === "failed" || textState === "failed") && <label className="plugin-share-copy-fallback">
        无法自动复制，请手动复制下方内容。
        <input readOnly value={textState === "failed" ? shareText : url} onFocus={(event) => event.currentTarget.select()} />
      </label>}
      {qrFailed && <p className="plugin-share-error" role="alert">二维码生成失败，请关闭后重新打开分享窗口。</p>}
      {saveFailed && <p className="plugin-share-error" role="alert">图片保存失败，请重试。</p>}
    </>
  );
}
