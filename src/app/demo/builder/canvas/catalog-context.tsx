"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { InitSheet } from "@/lib/atlas/init-sheet";

const CatalogContext = createContext<InitSheet | null>(null);

export function CatalogProvider({ sheet, children }: { sheet: InitSheet; children: ReactNode }) {
  return <CatalogContext.Provider value={sheet}>{children}</CatalogContext.Provider>;
}

export function useCanvasCatalog() {
  return useContext(CatalogContext);
}
