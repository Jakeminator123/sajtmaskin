"use client";

import { ArrowUpRight, Box, Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useBuilderPageController } from "@/app/builder/useBuilderPageController";
import { useAuthStore } from "@/lib/auth/auth-store";
import { deliveryDraftKey } from "../_lib/studio-order";
import { decodeSketch, sketchSnapshot } from "../_lib/studio-storage";
import { LabLogo } from "./lab-logo";
import { SiteMock } from "./site-mock";

export function initReady(input: { streaming: boolean; preview: string | null; live: boolean; release?: string | null; verification?: string | null }) {
  return !input.streaming && Boolean(input.preview) && input.live && input.release === "promoted" && input.verification === "passed";
}

function subscribeToStorage(update: () => void) {
  window.addEventListener("storage", update);
  return () => window.removeEventListener("storage", update);
}

export function StudioInit({ project, ownerId }: { project: string; ownerId: string | null }) {
  const router = useRouter();
  const params = useSearchParams();
  // The normal controller writes the accepted chat id during its stream. Keep that
  // navigation in the sketch until the real version passes the normal readiness gates.
  const workspaceRouter = useMemo(() => ({
    ...router,
    replace(href: string, options?: Parameters<typeof router.replace>[1]) {
      router.replace(href.startsWith("/builder?") ? "/demo" + href : href, options);
    },
  }), [router]);
  const vm = useBuilderPageController(workspaceRouter);
  const currentOwner = useAuthStore((auth) => auth.isInitialized ? auth.user?.id ?? null : ownerId);
  const snapshot = useSyncExternalStore(subscribeToStorage, () => ownerId && currentOwner === ownerId
    ? sketchSnapshot(deliveryDraftKey(project, ownerId)) : null, () => null);
  const sketch = useMemo(() => decodeSketch(snapshot)?.version, [snapshot]);
  const chatId = vm.chatId ?? params.get("chatId");
  const selected = vm.activeVersionId
    ? vm.effectiveVersionsList.find((v) => v.id === vm.activeVersionId || v.versionId === vm.activeVersionId)
    : undefined;
  const ready = initReady({
    streaming: vm.isAnyStreaming || vm.isCreatingChat, live: vm.previewLifecycle === "live",
    preview: vm.currentPreviewUrl, release: selected?.releaseState, verification: selected?.verificationState,
  });
  const destination = new URLSearchParams(params.toString());
  destination.delete("new");
  if (chatId) { destination.set("chatId", chatId); destination.delete("promptId"); }
  const href = "/builder?" + destination.toString();
  useEffect(() => {
    if (chatId && ready) router.replace(href);
  }, [chatId, ready, href, router]);

  const paused = vm.isAwaitingInput || vm.isAwaitingPlanApproval;
  const failed = vm.previewLifecycle === "failed" || vm.versionlessAborted || vm.authModalReason || selected?.verificationState === "failed";
  const canLeave = !vm.isAnyStreaming && !vm.isCreatingChat && (paused || failed || (!chatId && vm.initialPrompt));
  const status = paused ? "Byggmotorn behöver ditt svar" : failed ? "Bygget behöver din hjälp"
    : ready ? "Öppnar din färdiga sajt" : vm.isAnyStreaming || vm.isCreatingChat ? "Bygger första versionen"
      : vm.previewPending || selected ? "Kontrollerar förhandsvisningen" : vm.initialPrompt ? "Din beställning är sparad" : "Öppnar din beställning";
  return <main className="lab-root relative flex h-dvh flex-col overflow-hidden">
    <div className="lab-aurora pointer-events-none absolute inset-0" />
    <header className="relative flex h-14 shrink-0 items-center gap-3 px-4 text-sm">
      <LabLogo building={!ready && !failed} wordmarkFrom="2xl" /><span>{sketch?.content.brand ?? "Din sajt"}</span>
      <span role="status" className="ml-auto flex items-center gap-2 text-[var(--lab-muted)]">
        {failed || paused ? <Box className="size-4" /> : <Loader2 className="size-4 animate-spin" />}{status}
      </span>
    </header>
    <section aria-label="Skiss under generering" className="relative mx-3 mb-3 min-h-0 flex-1 overflow-auto rounded-3xl border border-white/10 bg-[var(--lab-panel)]">
      {sketch ? <SiteMock version={sketch} /> : <p className="p-8 text-white/70">{vm.initialPrompt || "Din första version förbereds."}</p>}
    </section>
    <div className="relative flex flex-wrap items-center justify-between gap-2 px-5 pb-4 text-xs text-[var(--lab-muted)]">
      <span>{vm.previewBuildError?.message || "Din skiss ligger kvar här tills första versionen är klar."}</span>
      {canLeave && <Link href={href} className="inline-flex items-center gap-1.5 text-white/85 underline-offset-4 hover:underline">
        {paused ? "Svara på byggmotorns fråga" : "Öppna beställningen i byggaren"} <ArrowUpRight className="size-3" />
      </Link>}
    </div>
  </main>;
}
