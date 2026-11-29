"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import type { CanvasResult } from "../builder/canvas/session-types";
import { useStudio, type Studio } from "../_lib/use-studio";

type DemoWorkspace = Studio & {
  inspection: { startedAt: number; result: CanvasResult } | null;
  setInspection: (value: DemoWorkspace["inspection"]) => void;
  canvasPrompt: string | null;
  setCanvasPrompt: (prompt: string | null) => void;
};
const WorkspaceContext = createContext<DemoWorkspace | null>(null);

export function DemoSession({ children }: { children: ReactNode }) {
  const workspace = useStudio();
  const [inspection, setInspection] = useState<DemoWorkspace["inspection"]>(null);
  const [canvasPrompt, setCanvasPrompt] = useState<string | null>(null);
  return (
    <WorkspaceContext.Provider
      value={{ ...workspace, canvasPrompt, setCanvasPrompt, inspection, setInspection }}
    >
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useDemoWorkspace(): DemoWorkspace {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) throw new Error("Demons arbetsyta kräver DemoSession.");
  return workspace;
}
