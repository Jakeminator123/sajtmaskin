"use client";

import { createContext, useContext, type ReactNode } from "react";
import { useStudio, type Studio } from "../_lib/use-studio";
import { useAuthStore } from "@/lib/auth/auth-store";

const WorkspaceContext = createContext<Studio | null>(null);
const OwnerContext = createContext<string | null>(null);
export const useDemoOwner = () => useContext(OwnerContext);

export function DemoSession({ children, ownerId = null }: { children: ReactNode; ownerId?: string | null }) {
  const owner = useAuthStore((auth) => auth.isInitialized ? auth.user?.id ?? null : ownerId);
  return <OwnerContext.Provider value={owner}><SessionState key={owner ?? "guest"}>{children}</SessionState></OwnerContext.Provider>;
}

function SessionState({ children }: { children: ReactNode }) {
  const workspace = useStudio();
  return <WorkspaceContext.Provider value={workspace}>{children}</WorkspaceContext.Provider>;
}

export function useDemoWorkspace(): Studio {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) throw new Error("Demons arbetsyta kräver DemoSession.");
  return workspace;
}
