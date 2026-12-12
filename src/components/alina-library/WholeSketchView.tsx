"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useInView } from "react-intersection-observer";
import { CircleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import type { LibrarySketch, SketchPart } from "@/lib/alina-library/sketch/model";
import { SKETCH_EFFECTS, SKETCH_PART_KIND_LABEL } from "@/lib/alina-library/sketch/model";
import { sketchChildren, sketchRouteSections } from "@/lib/alina-library/sketch/operations";
import { describeSketchTokens, sketchPreviewEffects, sketchPreviewTokens } from "@/lib/alina-library/sketch/tokens";
import { cn } from "@/lib/utils";
import { NoPreviewNotice, SourceChip } from "./lab-bits";
import { plural } from "./lab-text";
import { EMPTY_MOUNT_QUEUE, mayMount, mountQueueReducer, type MountQueueState } from "./mount-queue";
import { useItemSource } from "./use-item-source";

const LibraryPreviewFrame = dynamic(
  () => import("./LibraryPreviewFrame").then((m) => m.LibraryPreviewFrame),
  { ssr: false, loading: () => <Skeleton className="h-[320px] w-full rounded-lg" /> },
);

/** At most this many frames start at once; the rest wait their turn. */
const MAX_MOUNTING = 3;

interface FrameProps {
  part: SketchPart;
  sketch: LibrarySketch;
  allowed: boolean;
  onVisible(id: string): void;
  onSettled(id: string): void;
  onRelease(id: string): void;
}

/** The live preview of one part that has a library item, started when it scrolls into view and its turn comes. */
function PartFrame({ part, sketch, allowed, onVisible, onSettled, onRelease }: FrameProps) {
  const { ref, inView } = useInView({ rootMargin: "200px 0px", triggerOnce: true });
  const item = useItemSource(part.source, allowed);
  const look = useMemo(() => sketchPreviewTokens(sketch.tokens, part.tokens), [sketch.tokens, part.tokens]);
  const effects = useMemo(() => sketchPreviewEffects(sketch, part), [sketch, part]);

  useEffect(() => {
    if (inView && part.source) onVisible(part.id);
  }, [inView, part.id, part.source, onVisible]);

  // A frame that goes away while it still loads must not keep its slot.
  useEffect(() => () => onRelease(part.id), [part.id, onRelease]);

  const nothingToDraw = item.state === "error" || (item.state === "ready" && item.source.files.length === 0);
  useEffect(() => {
    if (nothingToDraw) onSettled(part.id);
  }, [nothingToDraw, part.id, onSettled]);

  return (
    <div ref={ref}>
      {!allowed ? (
        <div className="bg-muted/30 flex h-[280px] items-center justify-center rounded-lg border">
          <span className="text-muted-foreground text-xs">{inView ? "Väntar på sin tur …" : ""}</span>
        </div>
      ) : item.state === "error" ? (
        <div className="border-brand-warm/40 bg-brand-warm/[0.06] flex items-start gap-2 rounded-lg border p-4 text-sm">
          <CircleAlert className="text-brand-warm mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <p>Byggblocket gick inte att hämta: {item.message}</p>
        </div>
      ) : item.state === "ready" && item.source.files.length === 0 ? (
        <NoPreviewNotice warnings={item.source.warnings} />
      ) : item.state === "ready" ? (
        <LibraryPreviewFrame
          source={item.source}
          tokens={look.tokens}
          dark={look.dark}
          effects={effects}
          onStatus={(status) => {
            if (status.state !== "loading") onSettled(part.id);
          }}
        />
      ) : (
        <Skeleton className="h-[280px] w-full rounded-lg" />
      )}
    </div>
  );
}

function effectLabels(part: SketchPart): string {
  return part.effects
    .filter((e) => e.enabled)
    .map((e) => SKETCH_EFFECTS[e.id].label)
    .join(", ");
}

/** One section: its own library item when it has one, then the parts inside it that have one. */
function SectionPreview({
  part,
  index,
  sketch,
  queue,
  onVisible,
  onSettled,
  onRelease,
}: Omit<FrameProps, "allowed"> & { index: number; queue: MountQueueState }) {
  const inside = sketchChildren(sketch, part.id);
  const shown = inside.filter((child) => child.source);
  const described = inside.length - shown.length;
  const sectionEffects = effectLabels(part);

  return (
    <section aria-label={`${index + 1}. ${part.title}`} className="space-y-2">
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-1">
        <span className="text-muted-foreground font-[family-name:var(--font-heading)] text-sm tabular-nums">
          {index + 1}
        </span>
        <h3 className="font-[family-name:var(--font-heading)] text-sm font-semibold tracking-tight">{part.title}</h3>
        {part.source ? <SourceChip source={part.source} /> : null}
        {sectionEffects ? <span className="text-muted-foreground text-xs">{sectionEffects}</span> : null}
      </header>
      {part.source ? (
        <PartFrame
          part={part}
          sketch={sketch}
          allowed={mayMount(queue, part.id)}
          onVisible={onVisible}
          onSettled={onSettled}
          onRelease={onRelease}
        />
      ) : shown.length === 0 ? (
        <div className="border-border/80 text-muted-foreground flex h-40 flex-col items-center justify-center gap-1 rounded-lg border border-dashed bg-[repeating-linear-gradient(135deg,transparent_0_10px,hsl(var(--muted)/0.6)_10px_11px)] px-6 text-center text-sm">
          <span className="text-foreground/85 font-medium">{part.title}</span>
          <span className="text-xs">Inget byggblock än. Kodmodellen bygger sektionen från beskrivningen.</span>
        </div>
      ) : null}
      {shown.length ? (
        <ul className="border-border/60 space-y-4 border-l pl-4" aria-label={`Delar i ${part.title}`}>
          {shown.map((child) => {
            const childEffects = effectLabels(child);
            return (
              <li key={child.id} className="space-y-1.5">
                <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 px-1">
                  <span className="text-muted-foreground text-xs">{SKETCH_PART_KIND_LABEL[child.kind]}</span>
                  <span className="text-sm font-medium">{child.title}</span>
                  {child.source ? <SourceChip source={child.source} /> : null}
                  {childEffects ? <span className="text-muted-foreground text-xs">{childEffects}</span> : null}
                </div>
                <PartFrame
                  part={child}
                  sketch={sketch}
                  allowed={mayMount(queue, child.id)}
                  onVisible={onVisible}
                  onSettled={onSettled}
                  onRelease={onRelease}
                />
              </li>
            );
          })}
        </ul>
      ) : null}
      {described > 0 && (part.source || shown.length) ? (
        <p className="text-muted-foreground px-1 text-xs">
          {plural(described, "del", "delar")} till i sektionen byggs från beskrivningen.
        </p>
      ) : null}
    </section>
  );
}

/** Live previews of a page's sections and the library items inside them, in order, with the site's look applied. */
export function WholeSketchView({
  open,
  onOpenChange,
  sketch,
  route,
  onRoute,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  sketch: LibrarySketch;
  route: string;
  onRoute(route: string): void;
}) {
  const reducer = useMemo(() => mountQueueReducer(MAX_MOUNTING), []);
  const [queue, dispatch] = useReducer(reducer, EMPTY_MOUNT_QUEUE);
  const [shownRoute, setShownRoute] = useState(route);
  const [wasOpen, setWasOpen] = useState(open);
  const [opening, setOpening] = useState(0);
  // The parent opens the dialog through `open`: start on the board's page each time and start the line anew.
  // Each opening gets its own frames, so one reopened while the dialog was still closing asks for its turn again.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setShownRoute(route);
      setOpening((count) => count + 1);
    }
    dispatch({ type: "reset" });
  }
  const page = sketch.routes.some((r) => r.path === shownRoute) ? shownRoute : "/";
  const [queuedPage, setQueuedPage] = useState(page);
  if (page !== queuedPage) {
    setQueuedPage(page);
    dispatch({ type: "reset" });
  }
  const scrollRef = useRef<HTMLDivElement>(null);
  const sections = sketchRouteSections(sketch, page);
  const styleLines = describeSketchTokens(sketch.tokens);

  const onVisible = useCallback((id: string) => dispatch({ type: "visible", id }), []);
  const onSettled = useCallback((id: string) => dispatch({ type: "settled", id }), []);
  const onRelease = useCallback((id: string) => dispatch({ type: "release", id }), []);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="flex h-[96dvh] w-[min(1320px,98vw)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
      >
        <div className="border-border/70 flex flex-wrap items-center gap-x-5 gap-y-2 border-b px-5 py-3">
          <div className="min-w-0">
            <DialogTitle className="font-[family-name:var(--font-heading)] text-lg font-semibold tracking-tight">
              Hela skissen
            </DialogTitle>
            <DialogDescription className="text-xs">
              {sections.length
                ? `${plural(sections.length, "sektion", "sektioner")} i ordning, med sajtens stil.`
                : "Sidan har inga sektioner än."}
            </DialogDescription>
          </div>
          <div role="group" aria-label="Sida" className="bg-foreground/[0.05] flex rounded-lg p-0.5">
            {sketch.routes.map((r) => (
              <button
                key={r.path}
                type="button"
                aria-pressed={r.path === page}
                onClick={() => {
                  setShownRoute(r.path);
                  onRoute(r.path);
                  scrollRef.current?.scrollTo({ top: 0 });
                }}
                className={cn(
                  "focus-visible:ring-ring rounded-md px-3 py-1 text-xs transition-colors focus-visible:ring-2 focus-visible:outline-none",
                  r.path === page
                    ? "bg-background text-foreground ring-border shadow-xs ring-1"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {r.title}
              </button>
            ))}
          </div>
          {styleLines.length ? (
            <p className="text-muted-foreground hidden min-w-0 flex-1 truncate text-xs lg:block" title={styleLines.join(", ")}>
              {styleLines.join(", ")}
            </p>
          ) : (
            <span className="flex-1" />
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Stäng"
            onClick={() => onOpenChange(false)}
            className="dark:hover:bg-foreground/[0.07] ml-auto"
          >
            <X aria-hidden="true" />
          </Button>
        </div>
        <div ref={scrollRef} className="scrollbar-thin min-h-0 flex-1 overflow-y-auto bg-[hsl(var(--background))] px-6 py-6">
          <div className="mx-auto max-w-[1200px] space-y-8">
            {sections.map((part, index) => (
              <SectionPreview
                key={`${opening}:${part.id}`}
                part={part}
                index={index}
                sketch={sketch}
                queue={queue}
                onVisible={onVisible}
                onSettled={onSettled}
                onRelease={onRelease}
              />
            ))}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
