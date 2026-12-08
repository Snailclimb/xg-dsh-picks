"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { CategoryDefinition } from "@/data/category-ids";
import type { IconManifest } from "@/data/plugin-icons";

type Presentation = { registry: readonly CategoryDefinition[]; icons: IconManifest; avatars?: Record<string, string>; authorCounts?: Record<string, number> };
const CatalogContext = createContext<Presentation | undefined>(undefined);

export function CatalogPresentation({ value, children }: { value?: Presentation; children: ReactNode }) {
  return <CatalogContext.Provider value={value}>{children}</CatalogContext.Provider>;
}

export function useCatalogPresentation() {
  return useContext(CatalogContext);
}
