"use client";

import Image from "next/image";
import {
  AppWindow,
  Cable,
  ChartColumn,
  Component,
  Info,
  PanelTop,
  Puzzle,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import type { LibraryCompatibility, LibraryItemRef } from "@/lib/alina-library/contract";
import { libraryItemId } from "@/lib/alina-library/contract";
import type { SketchPartKind, SketchPartTokens, SketchPhase } from "@/lib/alina-library/sketch/model";
import { SKETCH_PART_KIND_LABEL, SKETCH_PHASE_LABEL } from "@/lib/alina-library/sketch/model";
import { ALINA_PORTRAIT_SRC } from "@/components/kostnadsfri/alina-portrait";
import { cn } from "@/lib/utils";
import type { LabOpError } from "./lab-state";
import { COMPATIBILITY_LABEL, RADIUS_LABEL, RADIUS_PX } from "./lab-text";

export const KIND_ICON: Record<SketchPartKind, LucideIcon> = {
  section: PanelTop,
  component: Component,
  chart: ChartColumn,
  modal: AppWindow,
  effect: Sparkles,
  capability: Puzzle,
};

export function KindLabel({
  kind,
  hard = false,
  className,
}: {
  kind: SketchPartKind;
  hard?: boolean;
  className?: string;
}) {
  const Icon = hard ? Cable : KIND_ICON[kind];
  return (
    <span className={cn("text-muted-foreground inline-flex items-center gap-1 text-xs", className)}>
      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
      {hard ? "Koppling" : SKETCH_PART_KIND_LABEL[kind]}
    </span>
  );
}

/** `@registry/name`: an identifier, so it is set in mono. */
export function SourceChip({ source, className }: { source: LibraryItemRef; className?: string }) {
  const id = libraryItemId(source);
  return (
    <span
      title={source.style ? `${id} (stil ${source.style})` : id}
      className={cn(
        "border-border/80 bg-muted/60 text-muted-foreground inline-flex max-w-full min-w-0 items-center rounded-full border px-2 py-0.5 font-mono text-[11px] leading-4",
        className,
      )}
    >
      <span className="truncate">{id}</span>
    </span>
  );
}

/** Who put the part on the sketch: teal for Alina, blue for the customer. */
export function ByMarker({ by, className }: { by: "alina" | "customer"; className?: string }) {
  const label = by === "alina" ? "Alina lade till" : "Du lade till";
  return (
    <span title={label} className={cn("inline-flex items-center", className)}>
      <span
        aria-hidden="true"
        className={cn("size-1.5 rounded-full", by === "alina" ? "bg-brand-teal" : "bg-primary")}
      />
      <span className="sr-only">{label}</span>
    </span>
  );
}

const COMPAT_DOT: Record<LibraryCompatibility, string> = {
  candidate: "bg-brand-teal",
  "needs-adaptation": "bg-brand-amber",
  incompatible: "bg-brand-warm",
  unknown: "bg-muted-foreground/60",
};

export function CompatBadge({ compatibility, className }: { compatibility: LibraryCompatibility; className?: string }) {
  return (
    <span className={cn("text-foreground/85 inline-flex items-center gap-1.5 text-xs", className)}>
      <span aria-hidden="true" className={cn("size-1.5 rounded-full", COMPAT_DOT[compatibility])} />
      {COMPATIBILITY_LABEL[compatibility]}
    </span>
  );
}

/** Colour and corner overrides a part carries, as small dots. */
export function TokenDots({ tokens, className }: { tokens: SketchPartTokens; className?: string }) {
  const colors = [
    ["Primärfärg", tokens.primary],
    ["Accentfärg", tokens.accent],
    ["Bakgrund", tokens.background],
  ].filter((entry): entry is [string, string] => Boolean(entry[1]));
  if (!colors.length && !tokens.radius) return null;
  const summary = [
    ...colors.map(([label, value]) => `${label} ${value}`),
    ...(tokens.radius ? [`Hörn: ${RADIUS_LABEL[tokens.radius].toLowerCase()}`] : []),
  ].join(", ");
  return (
    <span
      className={cn("text-muted-foreground inline-flex items-center gap-1 text-[11px]", className)}
      title={`Egen stil på delen: ${summary}`}
    >
      <span className="sr-only">Egen stil på delen: {summary}</span>
      <span aria-hidden="true">Egen stil</span>
      {colors.map(([label, value]) => (
        <span
          key={label}
          aria-hidden="true"
          className="ring-border size-2.5 rounded-full ring-1"
          style={{ backgroundColor: value }}
        />
      ))}
      {tokens.radius ? <RadiusGlyph radius={tokens.radius} className="size-2.5" /> : null}
    </span>
  );
}

export function RadiusGlyph({ radius, className }: { radius: keyof typeof RADIUS_PX; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("border-foreground/70 inline-block border-t-[1.5px] border-l-[1.5px]", className)}
      style={{ borderTopLeftRadius: RADIUS_PX[radius] }}
    />
  );
}

/**
 * A refused sketch change, next to the control that asked for it. When the
 * rule names a phase that has to come first, a shortcut goes there.
 */
export function OpRefusal({
  error,
  onJump,
  className,
}: {
  error: LabOpError | null;
  onJump?: (phase: SketchPhase) => void;
  className?: string;
}) {
  if (!error) return null;
  return (
    <p
      role="status"
      className={cn(
        "border-brand-amber/30 bg-brand-amber/[0.07] text-foreground/90 flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-xs leading-5",
        className,
      )}
    >
      <Info className="text-brand-amber mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0">
        {error.reason}
        {error.needs && onJump ? (
          <>
            {" "}
            <button
              type="button"
              onClick={() => onJump(error.needs as SketchPhase)}
              className="text-brand-amber decoration-brand-amber/40 hover:decoration-brand-amber rounded-sm font-medium underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              Gå till {SKETCH_PHASE_LABEL[error.needs].toLowerCase()}
            </button>
          </>
        ) : null}
      </span>
    </p>
  );
}

/** Alina's face at any size. Decorative: her name or her words stand next to it. */
/**
 * Shown instead of a live preview when the item came without files: a licensed
 * register keeps its source on the server, so there is nothing to draw here.
 */
export function NoPreviewNotice({ warnings, className }: { warnings: readonly string[]; className?: string }) {
  return (
    <div
      role="note"
      className={cn(
        "border-border/80 text-muted-foreground flex min-h-40 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed px-6 py-8 text-center text-sm",
        className,
      )}
    >
      <span className="text-foreground/85 font-medium">Det här byggblocket går inte att visa här</span>
      <span className="max-w-[52ch] text-xs leading-5">
        {warnings[0] ?? "Källan följde inte med."} Uppbyggnaden och villkoren står under Underlag, och kodmodellen
        bygger delen i sajtens stil.
      </span>
    </div>
  );
}

export function AlinaFace({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "from-brand-teal/30 ring-brand-teal/40 inline-block shrink-0 overflow-hidden rounded-full bg-linear-to-b to-zinc-900 ring-1",
        className,
      )}
      style={{ width: size, height: size }}
    >
      <Image
        src={ALINA_PORTRAIT_SRC}
        alt=""
        width={size * 2}
        height={size * 2}
        className="size-full object-cover object-top"
      />
    </span>
  );
}

/** Small muted label for a group of controls: sentence case, no caps. */
export function FieldLabel({ children, htmlFor, className }: { children: React.ReactNode; htmlFor?: string; className?: string }) {
  const Comp = htmlFor ? "label" : "span";
  return (
    <Comp htmlFor={htmlFor} className={cn("text-muted-foreground text-xs font-medium", className)}>
      {children}
    </Comp>
  );
}
