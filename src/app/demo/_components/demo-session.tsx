"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import type { CanvasResult } from "../builder/canvas/session-types";
import { useStudio, type Studio } from "../_lib/use-studio";

import { initialGuide, type GuideDraft } from "../_lib/rosa-guide";

type DemoWorkspace = Studio & {
  guideDraft: GuideDraft | null;
  restoreGuide: (prompt: string, draft: GuideDraft) => void;
  patchGuide: (patch: Partial<GuideDraft>) => void;
  inspection: { startedAt: number; result: CanvasResult } | null;
  setInspection: (value: DemoWorkspace["inspection"]) => void;
  canvasPrompt: string | null;
  setCanvasPrompt: (prompt: string | null) => void;
};
const WorkspaceContext = createContext<DemoWorkspace | null>(null);

export function DemoSession({ children }: { children: ReactNode }) {
  const workspace = useStudio();
  const [savedGuide, setSavedGuide] = useState<{ scope: string; draft: GuideDraft } | null>(null);
  const first = workspace.state.versions[0] ?? workspace.state.pending?.version;
  const siteType = workspace.state.siteType;
  const scope = first ? JSON.stringify([first.createdAt, first.prompt, siteType]) : "";
  const guideDraft = first ? (savedGuide?.scope === scope ? savedGuide.draft : initialGuide(first, siteType)) : null;
  function restoreGuide(prompt: string, draft: GuideDraft) {
    const version = first?.prompt === prompt && siteType === draft.target ? first : workspace.sketchProject(prompt, "auto", draft.target);
    setCanvasPrompt(prompt);
    setSavedGuide({ scope: JSON.stringify([version.createdAt, version.prompt, draft.target]), draft });
  }
  function patchGuide(patch: Partial<GuideDraft>) {
    if (first) setSavedGuide((current) => ({ scope, draft: { ...(current?.scope === scope ? current.draft : initialGuide(first, siteType)), ...patch } }));
  }
  const [inspection, setInspection] = useState<DemoWorkspace["inspection"]>(null);
  const [canvasPrompt, setCanvasPrompt] = useState<string | null>(null);
  return (
    <WorkspaceContext.Provider
      value={{ ...workspace, canvasPrompt, setCanvasPrompt, inspection, setInspection, guideDraft, patchGuide, restoreGuide }}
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
