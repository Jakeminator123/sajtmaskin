"use client";

import { useMemo, useState } from "react";
import { Cable, Check, ChevronRight, CircleAlert, Copy, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { LibraryBuildDirective } from "@/lib/alina-library/contract";
import { directiveToBuildOrder } from "@/lib/alina-library/build-order";
import type { LibrarySketch } from "@/lib/alina-library/sketch/model";
import { SKETCH_EFFECTS, SKETCH_EFFECT_IDS, type SketchEffectId } from "@/lib/alina-library/sketch/model";
import { compileSketchDirective } from "@/lib/alina-library/sketch/compile";
import { cn } from "@/lib/utils";
import { AlinaFace, SourceChip } from "./lab-bits";
import { DIRECTIVE_ACTION_LABEL, plural, routeLabel } from "./lab-text";

type Origin = "sketch" | "alina";

function effectName(id: string): string {
  return (SKETCH_EFFECT_IDS as readonly string[]).includes(id) ? SKETCH_EFFECTS[id as SketchEffectId].label : id;
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="gap-1.5"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1600);
        } catch {
          setCopied(false);
        }
      }}
    >
      {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      {copied ? "Kopierad" : label}
    </Button>
  );
}

function Steps({ directive, sketch }: { directive: LibraryBuildDirective; sketch: LibrarySketch }) {
  return (
    <div className="space-y-6">
      <p className="text-[15px] leading-7">{directive.summary}</p>
      {directive.design.notes ? (
        <p className="text-muted-foreground border-border/70 border-l-2 pl-3 text-sm leading-6">{directive.design.notes}</p>
      ) : null}
      <ol className="space-y-2.5">
        {directive.steps.map((step, i) => {
          const partTitle = step.part ? sketch.parts.find((p) => p.id === step.part)?.title : undefined;
          return (
          <li key={`${step.part ?? "x"}-${i}`} className="bg-card border-border grid grid-cols-[32px_minmax(0,1fr)] gap-3 rounded-xl border px-4 py-3">
            <span className="bg-foreground/[0.07] text-foreground/80 flex size-7 items-center justify-center rounded-full font-[family-name:var(--font-heading)] text-xs font-semibold tabular-nums">
              {i + 1}
            </span>
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
                <div className="min-w-0 flex-1">
                  <p className="font-[family-name:var(--font-heading)] text-[15px] leading-snug font-semibold">
                    {partTitle ?? DIRECTIVE_ACTION_LABEL[step.target.action]}
                  </p>
                  <p className="text-muted-foreground mt-0.5 text-[13px] leading-5">
                    {partTitle ? (
                      <span className="text-foreground/80 mr-1.5 font-medium">{DIRECTIVE_ACTION_LABEL[step.target.action]}</span>
                    ) : null}
                    {step.target.placement ?? routeLabel(sketch, step.target.route)}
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
          );
        })}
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

function BuildOrder({ directive, sketch }: { directive: LibraryBuildDirective; sketch: LibrarySketch | undefined }) {
  const order = useMemo(() => {
    try {
      return { ok: true as const, value: directiveToBuildOrder(directive, sketch) };
    } catch (error) {
      return { ok: false as const, message: error instanceof Error ? error.message : "Okänt fel" };
    }
  }, [directive, sketch]);
  if (!order.ok) {
    return (
      <p className="text-brand-warm flex items-start gap-2 text-sm">
        <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        Byggordern gick inte att skriva: {order.message}
      </p>
    );
  }
  const { prompt, files, references, notes } = order.value;
  const refGroups: [string, string[]][] = [
    ["Byggblock", references.components],
    ["Paket", references.packages],
    ["Funktioner", references.capabilities],
  ];
  return (
    <div className="space-y-6">
      <section aria-labelledby="order-prompt" className="space-y-2">
        <div className="flex items-center gap-3">
          <h3 id="order-prompt" className="text-sm font-medium">
            Ordertext
          </h3>
          <span className="text-muted-foreground text-xs">{plural(prompt.length, "tecken", "tecken")}</span>
          <span className="ml-auto">
            <CopyButton text={prompt} label="Kopiera ordern" />
          </span>
        </div>
        <pre
          tabIndex={0}
          aria-label="Ordertexten till kodmodellen"
          className="bg-muted/40 scrollbar-thin max-h-[46vh] overflow-auto rounded-md p-3 font-mono text-xs leading-5 whitespace-pre-wrap"
        >
          {prompt}
        </pre>
      </section>
      <div className="grid gap-6 lg:grid-cols-2">
        <section aria-labelledby="order-refs" className="space-y-2">
          <h3 id="order-refs" className="text-sm font-medium">
            Referenser
          </h3>
          <dl className="space-y-2 text-xs">
            {refGroups.map(([label, list]) => (
              <div key={label} className="grid grid-cols-[90px_minmax(0,1fr)] gap-3">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="flex flex-wrap gap-1">
                  {list.length ? (
                    list.map((x) => (
                      <span key={x} className="bg-foreground/[0.06] rounded px-1.5 py-0.5 font-mono text-[11px]">
                        {x}
                      </span>
                    ))
                  ) : (
                    <span className="text-muted-foreground">Inga</span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </section>
        <section aria-labelledby="order-notes" className="space-y-2">
          <h3 id="order-notes" className="text-sm font-medium">
            Att tänka på
          </h3>
          {notes.length ? (
            <ul className="text-muted-foreground list-disc space-y-1 pl-5 text-xs leading-5">
              {notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground text-xs">Inget särskilt.</p>
          )}
        </section>
      </div>
      <section aria-labelledby="order-files" className="space-y-2">
        <h3 id="order-files" className="text-sm font-medium">
          Filer som följer med {files.length ? <span className="text-muted-foreground font-normal">({files.length})</span> : null}
        </h3>
        {files.length ? (
          <ul className="space-y-1">
            {files.map((file) => (
              <li key={file.path}>
                <details className="group">
                  <summary className="hover:bg-muted/50 focus-visible:ring-ring flex cursor-pointer list-none items-center gap-1.5 rounded-md px-2 py-1 font-mono text-xs focus-visible:ring-2 focus-visible:outline-none [&::-webkit-details-marker]:hidden">
                    <ChevronRight className="text-muted-foreground size-3.5 transition-transform group-open:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
                    {file.path}
                  </summary>
                  <pre className="bg-muted/40 scrollbar-thin mt-1 max-h-72 overflow-auto rounded-md p-3 font-mono text-xs leading-5">
                    {file.content}
                  </pre>
                </details>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-xs">Inga filer.</p>
        )}
      </section>
    </div>
  );
}

/**
 * "Starta riktiga sidan": the sketch compiled into the exact build directive
 * and the order text for the code model, for review. The lab starts nothing.
 */
export function DirectivePanel({
  open,
  onOpenChange,
  sketch,
  alinaDirective,
  initialOrigin = "sketch",
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  sketch: LibrarySketch;
  alinaDirective: LibraryBuildDirective | null;
  initialOrigin?: Origin;
}) {
  const [origin, setOrigin] = useState<Origin>(initialOrigin);
  const [wasOpen, setWasOpen] = useState(open);
  const [tab, setTab] = useState<"steps" | "order">("steps");
  // Each time the panel opens it starts from the directive it was opened for.
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) setOrigin(initialOrigin);
  }
  const compiled = useMemo(() => {
    if (!open) return null;
    try {
      return { ok: true as const, value: compileSketchDirective(sketch) };
    } catch (error) {
      return { ok: false as const, message: error instanceof Error ? error.message : "Okänt fel" };
    }
  }, [open, sketch]);

  const showAlina = origin === "alina" && alinaDirective !== null;
  const directive = showAlina ? alinaDirective : compiled?.ok ? compiled.value : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="flex h-[min(920px,94dvh)] w-[min(1040px,96vw)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
      >
        <div className="border-border/70 space-y-3 border-b px-6 pt-4 pb-3">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <DialogTitle className="font-[family-name:var(--font-heading)] text-xl font-semibold tracking-tight">
                Starta riktiga sidan
              </DialogTitle>
              <DialogDescription className="mt-1 text-sm">
                Testytan startar inget bygge. Byggordern visar exakt vad kodmodellen skulle få.
              </DialogDescription>
            </div>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Stäng" onClick={() => onOpenChange(false)} className="dark:hover:bg-foreground/[0.07]">
              <X aria-hidden="true" />
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {alinaDirective ? (
              <div role="group" aria-label="Vems byggorder" className="bg-foreground/[0.05] flex rounded-lg p-0.5">
                {(
                  [
                    ["sketch", "Från skissen"],
                    ["alina", "Alina skrev"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={origin === value}
                    onClick={() => setOrigin(value)}
                    className={cn(
                      "focus-visible:ring-ring inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs transition-colors focus-visible:ring-2 focus-visible:outline-none",
                      origin === value ? "bg-background text-foreground ring-border shadow-xs ring-1" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {value === "alina" ? <AlinaFace size={14} /> : null}
                    {label}
                  </button>
                ))}
              </div>
            ) : null}
            <div role="tablist" aria-label="Visa" className="flex gap-4">
              {(
                [
                  ["steps", "Byggdirektiv"],
                  ["order", "Byggorder till kodmodellen"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={tab === value}
                  onClick={() => setTab(value)}
                  className={cn(
                    "focus-visible:ring-ring -mb-[13px] border-b-2 px-0.5 pb-2.5 text-sm transition-colors focus-visible:ring-2 focus-visible:outline-none",
                    tab === value ? "border-primary text-foreground font-medium" : "text-muted-foreground hover:text-foreground border-transparent",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            {directive ? (
              <span className="text-muted-foreground ml-auto text-xs">
                {plural(directive.steps.length, "steg", "steg")}
                {directive.sketchRevision !== null ? `, skissens version ${directive.sketchRevision}` : ", fritt skriven"}
              </span>
            ) : null}
          </div>
        </div>
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-6 py-6">
          <div className="mx-auto max-w-3xl">
            {showAlina ? (
              <p className="text-brand-teal mb-5 flex items-center gap-2 text-xs">
                <AlinaFace size={18} />
                Alina skrev den här byggordern själv i samtalet.
              </p>
            ) : null}
            {!directive ? (
              <p className="text-brand-warm flex items-start gap-2 text-sm">
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                Skissen gick inte att göra om till en byggorder: {compiled && !compiled.ok ? compiled.message : "okänt fel."}
              </p>
            ) : tab === "steps" ? (
              <Steps directive={directive} sketch={sketch} />
            ) : (
              <BuildOrder directive={directive} sketch={showAlina ? undefined : sketch} />
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
