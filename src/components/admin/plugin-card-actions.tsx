"use client";

import { useId, useRef, useState, useTransition, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import SparklesIcon from "kubai-icons/icons/sparkles";
import EyeOffIcon from "kubai-icons/icons/eye-off";
import { Button } from "@/components/ui/button";
import { AdminApiError, adminApi, errorText } from "./api";

import { createAdminIcon } from "./animated-icon";

const Sparkles = createAdminIcon(SparklesIcon);
const EyeOff = createAdminIcon(EyeOffIcon);

function publicationError(error: unknown) {
  const issue = error instanceof AdminApiError && Array.isArray(error.detail) ? error.detail[0]?.message : null;
  return typeof issue === "string" ? issue : errorText(error);
}

export function PluginCardActions({ id, name, featured }: {
  id: string;
  name: string;
  featured: boolean;
}) {
  const client = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const dialogTitle = useId();
  const dialogDescription = useId();
  const [pending, startTransition] = useTransition();
  const [problem, setProblem] = useState<{ action: "feature" | "unpublish"; message: string } | null>(null);
  const path = "/admin/api/plugins/" + encodeURIComponent(id) + "/quick-publish";
  const featureLabel = featured ? "取消精选" : "设为精选";

  function publish(action: { action: "feature"; featured: boolean } | { action: "unpublish" }) {
    if (pending) return;
    setProblem(null);
    startTransition(async () => {
      try {
        await adminApi("POST", path, action, true);
        if (action.action === "unpublish") dialog.current?.close();
        await client.invalidateQueries({ queryKey: ["plugin-cards"] });
        void client.invalidateQueries({ queryKey: ["baseline-options"] });
      } catch (error) {
        setProblem({ action: action.action, message: publicationError(error) });
      }
    });
  }

  function remove(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    publish({ action: "unpublish" });
  }

  return <>
    <Button variant="outline" disabled={pending} aria-label={featureLabel + " " + name}
      onClick={() => publish({ action: "feature", featured: !featured })}>
      <Sparkles size={16} trigger="parent" aria-hidden="true" />{featureLabel}
    </Button>
    <Button variant="ghost" className="admin-card-remove" disabled={pending} aria-label={"下架 " + name}
      onClick={() => { setProblem(null); dialog.current?.showModal(); }}>
      <EyeOff size={16} trigger="parent" aria-hidden="true" />下架
    </Button>
    <dialog ref={dialog} className="admin-card admin-remove-dialog" aria-labelledby={dialogTitle} aria-describedby={dialogDescription}
      onCancel={event => { if (pending) event.preventDefault(); }}>
      <form className="admin-stack" onSubmit={remove}>
        <h2 id={dialogTitle} className="admin-card-title">下架「{name}」？</h2>
        <p id={dialogDescription} className="admin-meta">插件会从前台目录移除，后台保留资料和历史记录。关联的独立插件分组会一并更新。</p>
        {problem?.action === "unpublish" && <p role="alert" className="admin-bad">{problem.message}</p>}
        <div className="admin-remove-dialog-actions">
          <Button variant="outline" disabled={pending} onClick={() => dialog.current?.close()}>取消</Button>
          <Button type="submit" className="admin-remove-confirm" disabled={pending} waiting={pending}>{pending ? "下架中" : "确认下架"}</Button>
        </div>
      </form>
    </dialog>
    {problem?.action === "feature" && <p className="admin-bad admin-card-action-message" role="alert">{problem.message}</p>}
    {pending && <p className="admin-meta admin-card-action-message" role="status">正在更新前台目录…</p>}
  </>;
}
