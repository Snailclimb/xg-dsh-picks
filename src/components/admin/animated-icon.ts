import type { KubaiIconData } from "kubai-icons";
import { createKubaiIcon } from "kubai-icons-react";

export function createAdminIcon(icon: KubaiIconData) {
  // Use SVG presentation attributes for Kubai's paints under the admin CSP.
  // The bundled icon geometry and animation hooks stay intact.
  const markup = icon.markup.replace(/ style="([^"]+)"/g, (_attribute, declarations: string) =>
    Array.from(
      declarations.matchAll(/(?:^|;)(stop-color|flood-color|fill|stroke):([^;]+)/g),
      ([, name, value]) => ` ${name}="${value}"`,
    ).join(""),
  );
  return createKubaiIcon(icon.name, { ...icon, markup });
}
