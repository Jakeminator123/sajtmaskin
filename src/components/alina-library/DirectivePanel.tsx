"use client";

import { Cable, ChevronRight } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { LibraryBuildDirective } from "@/lib/alina-library/contract";
import { SKETCH_EFFECTS, SKETCH_EFFECT_IDS, type SketchEffectId } from "@/lib/alina-library/sketch/model";
import { SourceChip } from "./lab-bits";
import { DIRECTIVE_ACTION_LABEL } from "./lab-text";

function effectName(id: string): string {
  return (SKETCH_EFFECT_IDS as readonly string[]).includes(id) ? SKETCH_EFFECTS[id as SketchEffectId].label : id;
}

export function DirectivePanel({ open, onOpenChange, directive }: {
  open: boolean;
  onOpenChange(open: boolean): void;
  directive: LibraryBuildDirective | null;
}) {
  if (!directive) return null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-auto sm:max-w-3xl">
        <DialogTitle>Alinas förslag</DialogTitle>
        <DialogDescription>Exempel från biblioteket. Inga ändringar sparas på ett projekt.</DialogDescription>
        <Steps directive={directive} />
      </DialogContent>
    </Dialog>
  );
}

function Steps({ directive }: { directive: LibraryBuildDirective }) {
  return (
    <div className="space-y-6">
      <p className="text-[15px] leading-7">{directive.summary}</p>
      {directive.design.notes ? (
        <p className="text-muted-foreground border-border/70 border-l-2 pl-3 text-sm leading-6">{directive.design.notes}</p>
      ) : null}
      <ol className="space-y-2.5">
        {directive.steps.map((step, i) => (
          <li key={`${step.part ?? "x"}-${i}`} className="bg-card border-border grid grid-cols-[32px_minmax(0,1fr)] gap-3 rounded-xl border px-4 py-3">
            <span className="bg-foreground/[0.07] text-foreground/80 flex size-7 items-center justify-center rounded-full font-[family-name:var(--font-heading)] text-xs font-semibold tabular-nums">
              {i + 1}
            </span>
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
                <div className="min-w-0 flex-1">
                  <p className="font-[family-name:var(--font-heading)] text-[15px] leading-snug font-semibold">
                    {DIRECTIVE_ACTION_LABEL[step.target.action]}
                  </p>
                  <p className="text-muted-foreground mt-0.5 text-[13px] leading-5">
                    {step.target.placement ?? step.target.route}
                  </p>
                </div>
                {step.source ? <SourceChip source={step.source} className="mt-0.5" /> : null}
              </div>
              {step.effects.length || step.dependencies.length || step.adaptations.length ? (
                <dl className="text-muted-foreground grid gap-x-6 gap-y-1 text-xs sm:grid-cols-[auto_minmax(0,1fr)]">
                  {step.effects.length ? (
                    <>
                      <dt>Effekter</dt>
                      <dd className="text-foreground/85">{step.effects.map(effectName).join(", ")}</dd>
                    </>
                  ) : null}
                  {step.adaptations.length ? (
                    <>
                      <dt>Anpassa</dt>
                      <dd className="text-foreground/85">{step.adaptations.join(", ")}</dd>
                    </>
                  ) : null}
                  {step.dependencies.length ? (
                    <>
                      <dt>Paket</dt>
                      <dd className="text-foreground/85 font-mono text-[11px]">{step.dependencies.join(", ")}</dd>
                    </>
                  ) : null}
                </dl>
              ) : null}
              <details className="group">
                <summary className="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex cursor-pointer list-none items-center gap-1 rounded-sm text-xs focus-visible:ring-2 focus-visible:outline-none [&::-webkit-details-marker]:hidden">
                  <ChevronRight className="size-3.5 transition-transform group-open:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
                  Instruktion till kodmodellen
                  {step.part ? <span className="font-mono text-[10.5px]">({step.part})</span> : null}
                </summary>
                <p className="bg-muted/40 mt-2 rounded-md p-3 text-xs leading-5 whitespace-pre-wrap">{step.instruction}</p>
              </details>
            </div>
          </li>
        ))}
      </ol>
      {directive.deferred.length ? (
        <section aria-labelledby="deferred-head" className="border-brand-amber/35 bg-brand-amber/[0.03] space-y-2 rounded-xl border border-dashed px-4 py-3">
          <h3 id="deferred-head" className="flex items-center gap-2 text-sm font-medium">
            <Cable className="text-brand-amber size-4" aria-hidden="true" />
            Väntar till ett eget steg
          </h3>
          <ul className="space-y-1.5">
            {directive.deferred.map((d) => (
              <li key={`${d.title}-${d.capabilityId ?? ""}`} className="text-sm leading-6">
                <span className="font-medium">{d.title}</span>
                <span className="text-muted-foreground">: {d.reason}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
