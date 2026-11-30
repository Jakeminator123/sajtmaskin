"use client";

import { ArrowRight, Workflow } from "lucide-react";
import Link from "next/link";
import type { DemoPreferences, Studio } from "../_lib/use-studio";
import { useDemoWorkspace } from "./demo-session";

export function CanvasLink({ prompt, compact = false, preferences }: { prompt: string; compact?: boolean; preferences?: DemoPreferences }) {
  const { setCanvasPrompt, set } = useDemoWorkspace();
  return (
    <Link
      href="/demo/builder/canvas"
      prefetch={false}
      onNavigate={() => {
        setCanvasPrompt(prompt.trim() || null);
        if (preferences) set(preferences);
      }}
      aria-label="Öppna genereringscanvas"
      title="Öppna genereringscanvas"
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-pink-300/35 bg-pink-300/[0.07] px-2.5 py-1.5 text-xs text-pink-200 hover:bg-pink-300/15"
    >
      <Workflow size={15} aria-hidden="true" />
      <span className={compact ? "hidden xl:inline" : undefined}>Canvas</span>
    </Link>
  );
}

export function RosaGuideLink({ studio, returning = false }: { studio: Studio; returning?: boolean }) {
  return (
    <Link
      href={returning ? "/demo/builder" : "/demo/builder?guide=rosa"}
      prefetch={false}
      scroll={false}
      onNavigate={() => studio.set({ view: "preview", compare: false, inspect: false, selectedSection: null })}
      className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border border-pink-300/35 px-3 text-xs font-semibold text-pink-200 hover:bg-pink-200/10 focus-visible:outline-pink-200"
    >
      {returning ? "Tillbaka till demon" : "Bygg steg för steg"}
      <ArrowRight size={14} aria-hidden className={returning ? "order-first rotate-180" : undefined} />
    </Link>
  );
}
