"use client";

import { createContext, useContext, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { AdminApiError, adminApi, errorText } from "./api";

const maxBulkReject = 100;

type SelectionContextValue = {
  ids: string[];
  disabled: boolean;
  toggle: (candidateId: string) => void;
  deselect: (candidateId: string) => void;
};

const Selection = createContext<SelectionContextValue | null>(null);

function apiFailureMessage(error: unknown) {
  const issue = error instanceof AdminApiError && Array.isArray(error.detail) ? error.detail[0]?.message : undefined;
  return typeof issue === "string" ? issue : errorText(error);
}

export function CandidateSelection({ candidateId, name }: { candidateId: string; name: string }) {
  const selection = useContext(Selection);
  if (!selection) return null;
  return (
    <label className="admin-inline-stats admin-candidate-select">
      <input
        type="checkbox"
        aria-label={"选择 " + name}
        checked={selection.ids.includes(candidateId)}
        disabled={selection.disabled}
        onChange={() => selection.toggle(candidateId)}
      />
      选择
    </label>
  );
}

export function CandidateRejectButton({ candidateId, version, name }: {
  candidateId: string;
  version: number;
  name: string;
}) {
  const router = useRouter();
  const selection = useContext(Selection);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  async function reject() {
    if (busy || selection?.disabled) return;
    setBusy(true);
    setProblem("");
    try {
      await adminApi("POST", "/admin/api/candidates/" + encodeURIComponent(candidateId) + "/reviews", {
        version,
        decision: "rejected",
        reason: "",
      }, true);
      selection?.deselect(candidateId);
      router.refresh();
    } catch (error) {
      setProblem(apiFailureMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        variant="outline"
        className="admin-candidate-reject-button"
        disabled={busy || Boolean(selection?.disabled)}
        waiting={busy}
        aria-label={"拒绝 " + name}
        onClick={() => void reject()}
      >
        拒绝
      </Button>
      {problem && <p role="alert" className="admin-bad admin-card-action-message">{problem}</p>}
    </>
  );
}

export function BulkCandidateActions({ rows, children }: {
  rows: { candidateId: string; version: number; canReject: boolean }[];
  children: ReactNode;
}) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [selected, setSelected] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState("");
  const [message, setMessage] = useState("");

  const rejectableRows = rows.filter((row) => row.canReject);
  const selectedRows = rejectableRows.filter((row) => selected.includes(row.candidateId));
  const ids = selectedRows.map((row) => row.candidateId);
  const tooMany = selectedRows.length > maxBulkReject;
  const allSelected = rejectableRows.length > 0 && selectedRows.length === rejectableRows.length;

  function openConfirm() {
    setProblem("");
    setMessage("");
    dialog.current?.showModal();
  }

  async function submitBulkReject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !selectedRows.length || tooMany) return;
    setPending(true);
    setProblem("");
    try {
      const result = await adminApi<{ count: number }>("POST", "/admin/api/candidates/bulk", {
        action: "reject",
        items: selectedRows.map(({ candidateId, version }) => ({ candidateId, version })),
      }, true);
      dialog.current?.close();
      setSelected([]);
      setMessage(`已拒绝 ${result.count} 个候选。`);
      router.refresh();
    } catch (error) {
      setProblem(apiFailureMessage(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <Selection.Provider value={{
      ids,
      disabled: pending,
      toggle: (candidateId) => {
        setSelected((current) => current.includes(candidateId) ? current.filter((item) => item !== candidateId) : [...current, candidateId]);
      },
      deselect: (candidateId) => {
        setSelected((current) => current.filter((item) => item !== candidateId));
      },
    }}>
      {rejectableRows.length > 0 ? (
        <div className="admin-inline-stats admin-bulk-bar admin-mb">
          <label className="admin-inline-stats admin-candidate-select">
            <input
              type="checkbox"
              checked={allSelected}
              ref={input => { if (input) input.indeterminate = selectedRows.length > 0 && !allSelected; }}
              disabled={pending}
              onChange={(event) => setSelected(event.target.checked ? rejectableRows.map((row) => row.candidateId) : [])}
            />
            全选已显示
          </label>
          <span className="admin-meta">已选 {selectedRows.length} 项</span>
          <Button
            variant="outline"
            className="admin-candidate-reject-button"
            disabled={!selectedRows.length || tooMany || pending}
            onClick={openConfirm}
          >
            批量拒绝
          </Button>
          {tooMany && <span className="admin-meta">每次最多操作 {maxBulkReject} 项，请减少选择。</span>}
          {message && <span role="status" className="admin-meta">{message}</span>}
        </div>
      ) : message ? (
        <p role="status" className="admin-meta admin-mb">{message}</p>
      ) : null}
      <dialog
        ref={dialog}
        className="admin-card admin-remove-dialog"
        aria-labelledby={title}
        onCancel={(event) => { if (pending) event.preventDefault(); }}
      >
        <form className="admin-stack" onSubmit={(event) => void submitBulkReject(event)}>
          <h2 className="admin-card-title" id={title}>拒绝选中的 {selectedRows.length} 个候选？</h2>
          <p className="admin-meta">确认后这些候选将移至已拒绝，无需填写理由。之后仍可在详情页重新审核。</p>
          {problem && <p role="alert" className="admin-bad">{problem}</p>}
          <div className="admin-remove-dialog-actions">
            <Button variant="outline" disabled={pending} onClick={() => dialog.current?.close()}>取消</Button>
            <Button type="submit" className="admin-remove-confirm" waiting={pending} disabled={pending || !selectedRows.length}>
              确认拒绝
            </Button>
          </div>
        </form>
      </dialog>
      {children}
    </Selection.Provider>
  );
}
