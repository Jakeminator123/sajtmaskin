"use client";

import { resolveBuilderUi } from "@/lib/builder/studio-ui";
import { Loader2 } from "lucide-react";
import { Suspense } from "react";
import { BuilderShellContent } from "./BuilderShellContent";
import { useBuilderPageController } from "./useBuilderPageController";

function BuilderContent({ studioAvailable }: { studioAvailable: boolean }) {
  const vm = useBuilderPageController();
  return (
    <BuilderShellContent
      {...vm}
      studio={resolveBuilderUi(vm.searchParams.get("ui"), studioAvailable) === "studio"}
    />
  );
}

export function BuilderPageClient({ studioAvailable }: { studioAvailable: boolean }) {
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
      <BuilderContent studioAvailable={studioAvailable} />
    </Suspense>
  );
}
