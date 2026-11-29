"use client";

import { createContext, useContext, type ReactNode } from "react";
import { createExampleWorkspace, useStudio, type Studio } from "../_lib/use-studio";

const WorkspaceContext = createContext<Studio | null>(null);

export function DemoSession({ children }: { children: ReactNode }) {
  const workspace = useStudio(createExampleWorkspace);
  return <WorkspaceContext.Provider value={workspace}>{children}</WorkspaceContext.Provider>;
}

export function useDemoWorkspace(): Studio {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) throw new Error("Demons arbetsyta kräver DemoSession.");
  return workspace;
}
