"use client";

import { useLayoutEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { editSketch } from "@/components/alina-library/edit-sketch";
import { initLabState, labReducer, type LabAction } from "@/components/alina-library/lab-state";
import { SketchSite } from "@/components/alina-library/SketchSite";
import { SKETCH_EFFECTS, type LibrarySketch, type SketchOp, type SketchPart, type SketchPhase } from "@/lib/alina-library/sketch/model";
import { sketchBuildReadiness, sketchPhaseStatus } from "@/lib/alina-library/sketch/sequence";
import { initialSketch } from "@/lib/builder/preparation/sketch-sections";
import { GALLERY_ID } from "@/lib/builder/preparation/sketch-content";
import type { PreparationBasisV1 } from "@/lib/builder/preparation/types";
import { usePreparationCatalogs } from "@/lib/builder/preparation/use-preparation-catalogs";
import { STYLE_CHOICE_LABELS } from "@/lib/builder/init-build-choices";
import type { BusinessFactsPersisted } from "@/lib/projects/business-facts-schema";

const SketchBoard = dynamic(() => import("@/components/alina-library/SketchBoard").then((m) => m.SketchBoard));
const PartOverlay = dynamic(() => import("@/components/alina-library/PartOverlay").then((m) => m.PartOverlay));
const StylePanel = dynamic(() => import("@/components/alina-library/StylePanel").then((m) => m.StylePanel));

/** History is local to this project. Only the preparation controller persists the present sketch. */
export function PrepSketchEditor({ basis, sketch, business, locked, onChange, onAsk }: {
  basis: PreparationBasisV1; sketch: LibrarySketch; locked: boolean;
  business?: BusinessFactsPersisted | null;
  onChange(sketch: LibrarySketch): void; onAsk?: (part: SketchPart) => void;
}) {
  const [state, setState] = useState(() => initLabState(sketch));
  const [board, setBoard] = useState(!sketch.parts.length);
  const [page, setPage] = useState("/");
  const [flash, setFlash] = useState<{ phase: SketchPhase; nonce: number } | null>(null);
  const route = sketch.routes.some((r) => r.path === page) ? page : "/";
  const current = useRef(state);
  const { choices } = basis;
  const excluded = choices.excludedDossierIds ?? [];
  const preview = { photos: basis.sourcePhotos, business, galleryExcluded: excluded.includes(GALLERY_ID) };
  const ids = [...new Set([...(choices.dossierIds ?? []), ...sketch.parts.flatMap((part) =>
    part.effects.flatMap((effect) => {
      const id = SKETCH_EFFECTS[effect.id].dossierId;
      return id && !excluded.includes(id) ? [id] : [];
    }))])];
  const catalog = usePreparationCatalogs(Boolean(ids.length || excluded.length), choices.siteType, choices.variantId);
  const entries = catalog.dossiers?.groups.flatMap((group) => group.dossiers);
  const label = (id: string) => {
    const entry = entries?.find((item) => item.id === id);
    return entry ? entry.label + (entry.deferredInDesign ? " (kopplas senare)" : "") : id;
  };

  // A proposal, reload or stale-tab resolution replaces the editor's undo baseline.
  if (state.sketch.present !== sketch) {
    setState(JSON.stringify(state.sketch.present) === JSON.stringify(sketch)
      ? { ...state, sketch: { ...state.sketch, present: sketch } } : initLabState(sketch));
  }
  useLayoutEffect(() => { current.current = state; }, [state]);
  const send = (action: LabAction) => {
    const previous = current.current;
    const next = labReducer(previous, action);
    if (locked && next.sketch.present !== previous.sketch.present) return;
    current.current = next;
    setState(next);
    if (next.sketch.present !== previous.sketch.present) onChange(next.sketch.present);
  };
  const apply = (ops: SketchOp[], target: string) => editSketch(current.current.sketch.present, locked, ops, target, send);
  const openPart = (partId: string) => send({ type: "overlay", overlay: { kind: "part", partId } });
  const closePart = () => send({ type: "overlay", overlay: null });
  const style = (open: boolean) => send({ type: "panel", panel: open ? "style" : null });
  const jump = (phase: SketchPhase) => {
    closePart();
    style(phase === "style");
    if (phase !== "style") {
      setBoard(true);
      setFlash({ phase, nonce: Date.now() });
    }
  };
  const shared = { sketch, locked, apply, opError: state.opError, onJump: jump };

  return <TooltipProvider>
    <div className="my-4 min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="mr-auto font-semibold">Din skiss</h3>
        {!board && <Button type="button" size="sm" variant="outline" disabled={locked} onClick={() => style(true)}>Stil och rörelse</Button>}
        {!board && <Button type="button" size="sm" variant="outline" onClick={() => setBoard(true)}>
          Sidor, sektioner och effekter
        </Button>}
      </div>
      {board ? <SketchBoard {...shared} galleryExcluded={preview.galleryExcluded} className="h-[70dvh] rounded-xl border" phases={sketchPhaseStatus(sketch)}
        readiness={sketchBuildReadiness(sketch)} activeRoute={route} onActiveRoute={setPage}
        past={state.sketch.past} future={state.sketch.future}
        onUndo={() => send({ type: "undo" })} onRedo={() => send({ type: "redo" })}
        highlight={state.highlight} onHighlightDone={(partId) => send({ type: "highlight-done", partId })}
        onOpenPart={openPart} onAskAbout={onAsk} onOpenStyle={() => style(true)} onOpenWhole={() => setBoard(false)}
        onClear={() => send({ type: "sketch/commit", by: "customer", label: "Tömde skissen", sketch: initialSketch(basis, sketch.name) })}
        flash={flash} />
        : <SketchSite sketch={sketch} styleChoice={choices.style} route={route} onRoute={setPage} {...preview}
            onEdit={locked ? undefined : (part) => openPart(part.id)} />}
      <div className="text-muted-foreground space-y-1 text-xs">
        {choices.style !== "auto" && <p>Uttryck · {STYLE_CHOICE_LABELS[choices.style]}</p>}
        {basis.requirements.goals.length > 0 && <p>Mål · {basis.requirements.goals.join(" · ")}</p>}
        {basis.requirements.tone && <p>Ton · {basis.requirements.tone}</p>}
        {ids.length > 0 && <p>Funktioner och effektblock · {ids.map(label).join(" · ")}</p>}
        {excluded.length > 0 && <p>Bortvalda · {excluded.map(label).join(" · ")}</p>}
        <p>Skissen visar upplägg och exempel. Alina använder dina företagsuppgifter och byggval när du bekräftar.</p>
      </div>
    </div>
    {state.overlay?.kind === "part" && <PartOverlay {...shared} localPreview={preview} subject={state.overlay} activeRoute={route}
      onClose={closePart} onAdded={closePart} />}
    {state.panel === "style" && <StylePanel {...shared} open onOpenChange={style} />}
  </TooltipProvider>;
}
