import AppWindow from "kubai-icons-react/icons/app-window";
import BookOpen from "kubai-icons-react/icons/book-open";
import Code from "kubai-icons-react/icons/code";
import FileText from "kubai-icons-react/icons/file-text";
import LayoutDashboard from "kubai-icons-react/icons/layout-dashboard";
import Messages from "kubai-icons-react/icons/messages";
import Palette from "kubai-icons-react/icons/palette";
import Pencil from "kubai-icons-react/icons/pencil";
import Plug from "kubai-icons-react/icons/plug";
import TabletSmartphone from "kubai-icons-react/icons/tablet-smartphone";
import Workflow from "kubai-icons-react/icons/workflow";

export const categoryIcons = {
  development: Code,
  research: BookOpen,
  writing: Pencil,
  office: FileText,
  design: Palette,
  automation: Workflow,
  interface: LayoutDashboard,
  conversation: Messages,
  remote: TabletSmartphone,
  integration: Plug,
} satisfies Record<string, typeof Code>;

export const defaultCategoryIcon = AppWindow;

export function categoryIcon(id: string) {
  return Object.hasOwn(categoryIcons, id) ? categoryIcons[id as keyof typeof categoryIcons] : defaultCategoryIcon;
}
