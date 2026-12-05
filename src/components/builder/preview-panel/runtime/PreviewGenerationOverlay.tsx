"use client";

import { memo, useState } from "react";
import { Loader2 } from "lucide-react";
import { usePrefersReducedMotion } from "@/components/landing-v2/landing-hooks";
import {
  describeVersionWorkStep,
  type VersionDisplayStatus,
} from "@/lib/builder/version-status-display";
import { cn } from "@/lib/utils";

/**
 * Pillrets text. "Bygger v{n} · steg" sägs bara när den aktiva versionen själv
 * står i ett arbetssteg, så numret alltid är versionen som byggs. Annars är
 * texten neutral: en ström kan lika gärna vara ett svar i chatten som ett bygge.
 */
export function describeGenerationPill(input: {
  versionNumber?: number | null;
  status?: VersionDisplayStatus | null;
  repairPassIndex?: number;
}): string {
  const step = describeVersionWorkStep(input.status, input.repairPassIndex ?? 0);
  if (!step) return "Arbetar…";
  const n = input.versionNumber;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0
    ? `Bygger v${n} · ${step}`
    : step;
}

export interface PreviewGenerationOverlayProps {
  /** Ramen är ännu tom: första dokumentet för källan laddas. Visar skannerlinjen. */
  scanning: boolean;
  /** En generering pågår över en sajt som redan syns. Visar pillret och kantljuset. */
  generating: boolean;
  /** Pillrets text, se {@link describeGenerationPill}. */
  label: string;
  /** Versionen som ramen visar. Svepet nycklas på den. */
  versionId: string | null;
  /** Sant när `versionId` är den version som faktiskt syns och inget byggs. */
  versionOnScreen: boolean;
}

/**
 * Rörelselagret över förhandsvisningens iframe: skannerlinje medan ramen är
 * tom, pill med skimmertext medan en uppföljning byggs och ett ljussvep när en
 * ny version syns. Förlagan är /demo (`canvas.tsx`).
 *
 * Lagret är rent dekorativt. Det tar aldrig emot pekarhändelser, ligger under
 * fel- och versionsoverlayerna (z-10 och z-30) och är dolt för skärmläsare,
 * eftersom chatten redan äger statusraden. Allt animeras i CSS (`fx-*` i
 * globals.css), så en ström renderar inte om något här per token.
 */
export const PreviewGenerationOverlay = memo(function PreviewGenerationOverlay({
  scanning,
  generating,
  label,
  versionId,
  versionOnScreen,
}: PreviewGenerationOverlayProps) {
  // CSS-regeln för `prefers-reduced-motion` äger avstängningen. Hooken låter
  // oss dessutom låta bli att montera de rent rörliga noderna.
  const reducedMotion = usePrefersReducedMotion();

  // Svepet spelas en gång per version, första gången den syns. Latchen gör att
  // en senare omladdning av samma version (sidbyte i previewn) varken spelar
  // om svepet eller fryser det halvvägs.
  const [sweptVersionId, setSweptVersionId] = useState<string | null>(null);
  if (versionOnScreen && versionId && sweptVersionId !== versionId) {
    setSweptVersionId(versionId);
  }
  const showSweep = !reducedMotion && Boolean(versionId) && sweptVersionId === versionId;

  return (
    <div
      aria-hidden="true"
      data-testid="preview-generation-overlay"
      className="pointer-events-none absolute inset-0 z-[5] overflow-hidden"
    >
      {scanning && !reducedMotion ? (
        <div data-testid="preview-fx-scan" className="fx-scan" />
      ) : null}
      {showSweep ? (
        <div key={sweptVersionId} data-testid="preview-fx-sweep" className="fx-version-sweep" />
      ) : null}
      {generating ? (
        <>
          <div data-testid="preview-fx-edge" className="fx-edge-pulse" />
          <div className="absolute inset-x-0 top-3 flex justify-center px-3">
            <div
              data-testid="preview-generation-pill"
              className="fx-fade-in border-primary/40 flex max-w-full items-center gap-2 rounded-full border bg-black/85 px-3.5 py-1.5 text-xs font-medium shadow-lg"
            >
              <Loader2
                className="text-primary h-3.5 w-3.5 shrink-0 motion-safe:animate-spin"
                aria-hidden="true"
              />
              {/* bg-black/85 är samma golv som laddningskortet: skimrets
                  mörkaste ton (muted-foreground) klarar AA över en vit sajt. */}
              <span
                className={cn(
                  "min-w-0 truncate",
                  reducedMotion ? "text-zinc-100" : "fx-shimmer-text",
                )}
              >
                {label}
              </span>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
});
