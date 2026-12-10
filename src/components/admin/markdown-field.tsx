"use client";

import { useId, useState } from "react";
import { flushSync } from "react-dom";
import EyeIcon from "kubai-icons/icons/eye";
import PencilIcon from "kubai-icons/icons/pencil";
import { createAdminIcon } from "./animated-icon";
import MarkdownBody from "../markdown-body";

const Eye = createAdminIcon(EyeIcon);
const Pencil = createAdminIcon(PencilIcon);

export function AdminMarkdownField({
  label,
  value,
  onChange,
  rows = 5,
  minLength,
  maxLength,
  required,
  disabled,
  placeholder,
  className,
  previewClassName = "admin-markdown-preview-body",
  headingLevel = "h3",
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  rows?: number;
  minLength?: number;
  maxLength?: number;
  required?: boolean;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  previewClassName?: string;
  headingLevel?: "h2" | "h3";
}) {
  const id = useId();
  const [preview, setPreview] = useState(false);
  const trimmed = value.trim();
  const count = value.length;

  return (
    <div className={["admin-markdown-field", className].filter(Boolean).join(" ")}>
      <div className="admin-markdown-head">
        <label htmlFor={id}>{label}</label>
        <div className="admin-markdown-controls">
          {maxLength != null && (
            <span className="admin-markdown-count">
              {count} / {maxLength}
            </span>
          )}
          <div className="admin-markdown-tabs" role="group" aria-label={`${label}模式切换`}>
            <button
              type="button"
              className="admin-markdown-tab"
              aria-pressed={!preview}
              onClick={() => setPreview(false)}
            >
              <Pencil size={14} trigger="none" aria-hidden="true" />
              编辑
            </button>
            <button
              type="button"
              className="admin-markdown-tab"
              aria-pressed={preview}
              onClick={() => setPreview(true)}
            >
              <Eye size={14} trigger="none" aria-hidden="true" />
              预览
            </button>
          </div>
        </div>
      </div>
      <textarea
        id={id}
        rows={rows}
        minLength={minLength}
        maxLength={maxLength}
        required={required}
        disabled={disabled}
        placeholder={placeholder}
        value={value}
        hidden={preview}
        onInvalid={() => {
          // Reveal the field before the browser focuses it for native validation.
          if (preview) flushSync(() => setPreview(false));
        }}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      {preview && (
        <div className="admin-markdown-preview" aria-label={`${label}预览`}>
          {trimmed ? (
            <MarkdownBody body={trimmed} className={previewClassName} headingLevel={headingLevel} />
          ) : (
            <p className="admin-markdown-empty">暂无内容可预览</p>
          )}
        </div>
      )}
    </div>
  );
}
