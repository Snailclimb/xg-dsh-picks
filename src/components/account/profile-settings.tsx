"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import Copy from "kubai-icons-react/icons/copy";
import Dice from "kubai-icons-react/icons/dice";
import ExternalLink from "kubai-icons-react/icons/external-link";
import type { AccountViewer } from "@/lib/community";
import {
  customAvatarPreset, dicebearAvatar, dicebearCharacters, dicebearColors, dicebearExpressions, isDicebearCharacter, legacyAvatarPresets,
  normalizeProfileName, profileChanges, profileNameLimit, readCustomAvatar, type AvatarPreset, type CustomAvatar,
} from "@/lib/profile";
import { randomProfileNickname } from "@/lib/profile-nickname";
import { Avatar } from "../community/avatar";
import { messageFor, RequestError } from "../community/client";
import { ContributionBadge } from "../community/contribution-badge";
import { Button } from "../ui/button";
import { useFeedbackToast } from "../ui/feedback-toast";
import { Input } from "../ui/input";
import { useAccount } from "./session";

type ProfileDraft = { name: string; avatarPreset?: AvatarPreset };
const joinedDate = new Intl.DateTimeFormat("zh-CN", { dateStyle: "long", timeZone: "Asia/Shanghai" });

function randomOption<T extends string>(options: Record<T, unknown>, omit?: T): T {
  const choices = (Object.keys(options) as T[]).filter(value => value !== omit);
  return choices[Math.floor(Math.random() * choices.length)];
}

export function ProfileSettings({ viewer }: { viewer: AccountViewer }) {
  const { changeProfile, changePublicProfile, saving } = useAccount();
  const toast = useFeedbackToast();
  const [draft, setDraft] = useState<ProfileDraft>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [publicError, setPublicError] = useState("");
  const [generatedName, setGeneratedName] = useState("");
  const profile = draft ? { ...viewer, ...draft, name: normalizeProfileName(draft.name) || viewer.name } : viewer;
  const avatar = dicebearAvatar(draft?.avatarPreset);
  const presets: { value?: AvatarPreset; label: string }[] = [
    { label: "默认" },
    ...Object.entries(dicebearCharacters).map(([value, { label }]) => ({ value: value as CustomAvatar["character"], label })),
  ];
  const savedPreset = viewer.avatarPreset;
  if (savedPreset && Object.hasOwn(legacyAvatarPresets, savedPreset)) {
    presets.push({ value: savedPreset, label: legacyAvatarPresets[savedPreset as keyof typeof legacyAvatarPresets] });
  }

  function changeName(name: string, generated = false) {
    if (!draft) return;
    setError("");
    setGeneratedName(generated ? name : "");
    setDraft({ ...draft, name });
  }

  function changeCustomAvatar(options: CustomAvatar) {
    if (!draft) return;
    setDraft({ ...draft, avatarPreset: customAvatarPreset(options) });
  }

  function selectAvatar(preset?: AvatarPreset) {
    if (!draft) return;
    const custom = readCustomAvatar(draft.avatarPreset);
    if (custom && isDicebearCharacter(preset)) {
      changeCustomAvatar({ ...custom, character: preset });
      return;
    }
    setDraft({ ...draft, avatarPreset: preset });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || saving) return;
    setError("");
    const changes = profileChanges(viewer, draft);
    if (!changes) {
      setError(`请输入 1 至 ${profileNameLimit} 个字符的有效昵称。`);
      return;
    }
    try {
      if (Object.keys(changes).length) {
        await changeProfile(viewer.id, changes);
        setMessage(changes.name ? "昵称已提交，审核通过后生效。" : "个人资料已保存。");
      }
      setDraft(undefined);
    } catch (error) {
      setError(error instanceof RequestError && error.code === "INVALID_INPUT"
        ? "无法保存，请检查昵称和头像设置。" : messageFor(error));
    }
  }

  return <section className="account-profile-settings" aria-labelledby="profile-settings-title">
    <h2 id="profile-settings-title" className="section-title">个人资料</h2>
    <div className="account-profile">
      <Avatar {...profile} />
      <div>
        <div className="contribution-identity">
          <strong>{profile.name}</strong>
          <ContributionBadge level={viewer.contributionLevel ?? 1} size={24} />
        </div>
        {viewer.joinedAt && <p><time dateTime={viewer.joinedAt}>{joinedDate.format(new Date(viewer.joinedAt))}</time>加入社区</p>}
      </div>
      {!draft && <Button variant="outline" onClick={() => {
        setMessage("");
        setError("");
        setGeneratedName("");
        setDraft({ name: viewer.name, avatarPreset: viewer.avatarPreset });
      }}>编辑资料</Button>}
    </div>
    {viewer.nicknameReview && <p role="status">{viewer.nicknameReview.status === "pending"
      ? "新昵称正在审核，审核通过后生效。" : "上次昵称申请未通过审核，可编辑资料重新提交。"}</p>}
    {draft && <form className="account-profile-form" onSubmit={save}>
      <div className="account-profile-name">
        <label htmlFor="profile-name">昵称</label>
        <div className="account-profile-name-row">
          <Input id="profile-name" name="nickname" autoComplete="nickname" maxLength={profileNameLimit}
            value={draft.name} disabled={saving} onChange={event => changeName(event.target.value)} />
          <Button type="button" variant="outline" aria-controls="profile-name" disabled={saving}
            className="whitespace-nowrap px-2.5 text-[length:var(--font-small-size)]"
            onClick={() => changeName(randomProfileNickname(draft.name), true)}>
            <Dice size={16} variant="soft" trigger="none" aria-hidden="true" />
            随机昵称
          </Button>
        </div>
        <output className="sr-only">{generatedName && `已生成昵称：${generatedName}`}</output>
      </div>
      <div className="account-avatar-picker">
        <div className="account-avatar-heading">
          <span id="profile-avatar-label">头像</span>
          <Button type="button" variant="outline" className="min-h-9 px-2.5 text-[length:var(--font-small-size)]"
            disabled={saving} onClick={() => changeCustomAvatar({
              character: randomOption(dicebearCharacters, avatar?.character),
              expression: randomOption(dicebearExpressions),
              color: randomOption(dicebearColors),
            })}>
            <Dice size={16} variant="soft" trigger="none" aria-hidden="true" />
            随机头像
          </Button>
        </div>
        <fieldset className="account-avatar-options" aria-labelledby="profile-avatar-label" disabled={saving}>
          {presets.map(({ value, label }) => {
            const selected = (avatar ? avatar.character : draft.avatarPreset) === value;
            return <label className="account-avatar-option" key={value ?? "default"}>
              <input type="radio" className="sr-only" name="profile-avatar" value={value ?? ""}
                checked={selected} onChange={() => selectAvatar(value)} />
              <span><Avatar name={profile.name} image={viewer.image} avatarPreset={selected ? draft.avatarPreset : value} />{label}</span>
            </label>;
          })}
        </fieldset>
      </div>
      {avatar && <AvatarControls avatar={avatar} onChange={changeCustomAvatar} disabled={saving} />}
      <div className="account-profile-actions">
        <Button type="submit" waiting={saving} disabled={saving}>保存资料</Button>
        <Button type="button" variant="outline" disabled={saving} onClick={() => { setDraft(undefined); setError(""); }}>取消</Button>
      </div>
    </form>}
    {message && <p role="status">{message}</p>}
    {error && <p className="inline-problem" role="alert">{error}</p>}
    <div className="account-public-profile-card">
      <div className="account-setting-row">
        <div className="account-public-profile-copy">
          <div className="account-public-profile-heading">
            <h3>公开个人主页</h3>
            <span className={`account-status-pill ${viewer.publicProfile.enabled ? "is-on" : ""}`}>
              {viewer.publicProfile.enabled ? "已开启" : "未开启"}
            </span>
          </div>
          <p>开启后，访客可从你的评论进入公开主页，查看你在公开插件下的评论、已采纳贡献及勾选展示的清单。关闭后旧链接立即失效。</p>
        </div>
        <label className="account-switch" aria-label={viewer.publicProfile.enabled ? "关闭公开个人主页" : "开启公开个人主页"}>
          <input
            type="checkbox"
            checked={viewer.publicProfile.enabled}
            disabled={saving}
            onChange={async (event) => {
              const enabled = event.target.checked;
              setPublicError("");
              try {
                const next = await changePublicProfile(viewer.id, { enabled });
                toast(next.enabled ? "已开启公开个人主页" : "已关闭公开个人主页");
              } catch (err) {
                setPublicError(messageFor(err));
              }
            }}
          />
          <span className="account-switch-track" aria-hidden="true" />
        </label>
      </div>

      {viewer.publicProfile.enabled && viewer.publicProfile.href && (
        <>
          <div className="account-public-link-bar">
            <code className="account-public-link-path">{viewer.publicProfile.href}</code>
            <div className="account-public-link-actions">
              <Link className="account-compact-btn" href={viewer.publicProfile.href} prefetch={false}>
                <ExternalLink size={14} variant="soft" trigger="none" aria-hidden="true" />
                <span>访问主页</span>
              </Link>
              <button
                type="button"
                className="account-compact-btn"
                disabled={saving}
                onClick={async () => {
                  try {
                    const url = new URL(viewer.publicProfile.href!, window.location.origin).href;
                    await navigator.clipboard.writeText(url);
                    toast("已复制主页链接");
                  } catch {
                    setPublicError("无法复制链接，请手动从地址栏复制。");
                  }
                }}
              >
                <Copy size={14} variant="soft" trigger="none" aria-hidden="true" />
                <span>复制链接</span>
              </button>
            </div>
          </div>

          <div className="account-setting-row account-setting-divider">
            <div className="account-public-profile-copy">
              <strong>在公开主页展示我的收藏</strong>
              <p>默认关闭；关闭时不对外展示收藏标签页与收藏数量。</p>
            </div>
            <label className="account-switch" aria-label="在公开主页展示我的收藏">
              <input
                type="checkbox"
                checked={viewer.publicProfile.showFavorites}
                disabled={saving}
                onChange={async (event) => {
                  const showFavorites = event.target.checked;
                  setPublicError("");
                  try {
                    await changePublicProfile(viewer.id, { showFavorites });
                    toast(showFavorites ? "已在公开主页展示收藏" : "已隐藏公开主页的收藏");
                  } catch (err) {
                    setPublicError(messageFor(err));
                  }
                }}
              />
              <span className="account-switch-track" aria-hidden="true" />
            </label>
          </div>
        </>
      )}
      {publicError && <p className="inline-problem" role="alert">{publicError}</p>}
    </div>
  </section>;
}

function AvatarControls({ avatar, onChange, disabled }: {
  avatar: CustomAvatar;
  onChange: (avatar: CustomAvatar) => void;
  disabled: boolean;
}) {
  return <fieldset className="account-avatar-editor" disabled={disabled}>
    <legend>搭配头像</legend>
    <fieldset className="account-avatar-expressions">
      <legend>表情</legend>
      {Object.entries(dicebearExpressions).map(([value, label]) => <label key={value}>
        <input className="sr-only" type="radio" name="avatar-expression" value={value}
          checked={avatar.expression === value} onChange={() => onChange({ ...avatar, expression: value as CustomAvatar["expression"] })} />
        <span>{label}</span>
      </label>)}
    </fieldset>
    <fieldset className="account-avatar-colors">
      <legend>背景颜色</legend>
      {Object.entries(dicebearColors).map(([value, { label, hex }]) => <label key={value} title={label}>
        <input className="sr-only" type="radio" name="avatar-color" value={value} aria-label={label}
          checked={avatar.color === value} onChange={() => onChange({ ...avatar, color: value as CustomAvatar["color"] })} />
        <span aria-hidden="true" style={{ backgroundColor: hex }} />
      </label>)}
    </fieldset>
  </fieldset>;
}
