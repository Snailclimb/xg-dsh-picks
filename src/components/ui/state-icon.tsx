import Inbox from "kubai-icons-react/icons/inbox";
import CircleAlert from "kubai-icons-react/icons/circle-alert";
import Loader from "kubai-icons-react/icons/loader";

export function StateIcon({ kind }: { kind: "empty" | "error" | "loading" }) {
  const Icon = kind === "error" ? CircleAlert : kind === "loading" ? Loader : Inbox;
  return <span className="state-icon" data-kind={kind} aria-hidden="true"><Icon size={20} variant="soft" trigger="none" /></span>;
}
