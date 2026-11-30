"use client";

import { Loader2 } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { GUIDED_BUILD_SOURCE } from "@/lib/builder/guided-build-choices";
import { BuilderShellContent } from "./BuilderShellContent";
import { useBuilderPageController } from "./useBuilderPageController";

function BuilderContent() {
  const vm = useBuilderPageController();
  const guided = useSearchParams().get("source") === GUIDED_BUILD_SOURCE;
  return (
    <>
      <BuilderShellContent {...vm} />
      {guided && (
        <div aria-hidden="true" data-guided-builder-frame="" className="pointer-events-none fixed inset-0 z-40 rounded-md ring-2 ring-pink-400/70 ring-inset" />
      )}
    </>
  );
}

export function BuilderPageClient() {
  return (
    <Suspense
      fallback={
        <div className="bg-muted/30 flex h-screen items-center justify-center supports-[height:100dvh]:h-dvh">
          <div className="text-center">
            <Loader2 className="text-primary mx-auto h-8 w-8 animate-spin" />
            <p className="text-muted-foreground mt-4 text-sm">Laddar byggaren…</p>
          </div>
        </div>
      }
    >
      <BuilderContent />
    </Suspense>
  );
}
