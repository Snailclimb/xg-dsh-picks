import { AdminBadge } from "./primitives";

export const states = { pending: "待处理", resolved: "已处理", rejected: "已拒绝" };
const tones = { pending: "warning", resolved: "success", rejected: "danger" } as const;

export function FeedbackStatus({ status, accepted }: { status: keyof typeof states; accepted: boolean }) {
  return <AdminBadge dot tone={accepted ? "info" : tones[status]}>{accepted ? "已采纳" : states[status]}</AdminBadge>;
}
