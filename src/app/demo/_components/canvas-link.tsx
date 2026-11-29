"use client";

import { Workflow } from "lucide-react";
import Link from "next/link";
import { useDemoWorkspace } from "./demo-session";

export function CanvasLink({ prompt, compact = false }: { prompt: string; compact?: boolean }) {
  const { setCanvasPrompt } = useDemoWorkspace();
  return (
    <Link
      href="/demo/builder/canvas"
      prefetch={false}
      onNavigate={() => setCanvasPrompt(prompt.trim() || null)}
      aria-label="Öppna genereringscanvas"
      title="Öppna genereringscanvas"
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-pink-300/35 bg-pink-300/[0.07] px-2.5 py-1.5 text-xs text-pink-200 hover:bg-pink-300/15"
    >
      <Workflow size={15} aria-hidden="true" />
      <span className={compact ? "hidden xl:inline" : undefined}>Canvas</span>
    </Link>
  );
}
