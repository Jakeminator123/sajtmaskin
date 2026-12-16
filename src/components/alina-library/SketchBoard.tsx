"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Cable,
  Eraser,
  Globe,
  History,
  Layers,
  Palette,
  Pencil,
  Plus,
  Redo2,
  Rocket,
  Sparkles,
  Undo2,
  X,
} from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type {
  LibrarySketch,
  SketchEffectId,
  SketchOp,
  SketchPart,
  SketchPhase,
  SketchPhaseStatus,
} from "@/lib/alina-library/sketch/model";
import { SKETCH_EFFECTS, SKETCH_LIMITS, SKETCH_SITE_ROUTE } from "@/lib/alina-library/sketch/model";
import {
  sketchChildren,
  sketchRouteLooseParts,
  sketchRouteSections,
  sketchSiteParts,
} from "@/lib/alina-library/sketch/operations";
import { cn } from "@/lib/utils";
import { ByMarker, OpRefusal, RadiusGlyph } from "./lab-bits";
import type { LabOpError, SketchHistoryEntry } from "./lab-state";
import { plural, SKETCH_LOCKED_TEXT } from "./lab-text";
import { PhaseStrip } from "./PhaseStrip";
import { slugifyRoute } from "./placement";
import { PartTile, SectionPlate, type PartHandlers } from "./SketchParts";
import type { ApplyResult } from "./use-library-lab";

export interface SketchBoardProps {
  sketch: LibrarySketch;
  galleryExcluded?: boolean;
  /** Alina is answering: the board can be looked at, not changed. */
  locked: boolean;
  phases: SketchPhaseStatus[];
  readiness: { ready: boolean; reason: string | null };
  activeRoute: string;
  onActiveRoute(route: string): void;
  past: SketchHistoryEntry[];
  future: SketchHistoryEntry[];
  onUndo(): void;
  onRedo(): void;
  apply(ops: SketchOp[], target: string): ApplyResult;
  opError: LabOpError | null;
  highlight: string | null;
  onHighlightDone(partId: string): void;
  onOpenPart(partId: string): void;
  onAskAbout?(part: SketchPart): void;
  onOpenStyle(): void;
  onOpenWhole(): void;
  onOpenDirective?(): void;
  onClear(): void;
  onJump(phase: SketchPhase): void;
  /** A phase to bring into view (from the phase strip or a refusal). */
  flash: { phase: SketchPhase; nonce: number } | null;
  className?: string;
}

type Confirm =
  | { kind: "part"; part: SketchPart; children: number }
  | { kind: "route"; path: string; title: string; parts: number }
  | { kind: "clear" }
  | null;

const SITE_EFFECTS = (Object.keys(SKETCH_EFFECTS) as SketchEffectId[]).filter(
  (id) => SKETCH_EFFECTS[id].scope !== "section",
);

function AddPage({ locked, apply, opError, onAdded, onJump }: {
  locked: boolean;
  apply: SketchBoardProps["apply"];
  opError: LabOpError | null;
  onAdded(path: string): void;
  onJump(phase: SketchPhase): void;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const path = slugifyRoute(title);
  const error = opError?.target === "route:add" ? opError : null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="sm" disabled={locked} className="text-muted-foreground hover:text-foreground gap-1.5 dark:hover:bg-foreground/[0.07]">
          <Plus aria-hidden="true" />
          Ny sida
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 space-y-3">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!title.trim() || path === "/") return;
            const result = apply([{ op: "add_route", path, title: title.trim() }], "route:add");
            if (result.ok) {
              setTitle("");
              setOpen(false);
              onAdded(path);
            }
          }}
        >
          <div className="space-y-1">
            <label htmlFor="lab-new-page" className="text-sm font-medium">
              Ny sida
            </label>
            <Input
              id="lab-new-page"
              value={title}
              maxLength={SKETCH_LIMITS.titleChars}
              placeholder="Till exempel Priser"
              onChange={(e) => setTitle(e.target.value)}
              className="h-8"
            />
            <p className="text-muted-foreground font-mono text-[11px]">{title.trim() ? path : "/…"}</p>
          </div>
          <OpRefusal error={error} onJump={onJump} />
          <Button type="submit" size="sm" className="w-full" disabled={locked || !title.trim() || path === "/"}>
            Lägg till sidan
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

function AddSection({ locked, route, apply, opError, onJump }: {
  locked: boolean;
  route: string;
  apply: SketchBoardProps["apply"];
  opError: LabOpError | null;
  onJump(phase: SketchPhase): void;
}) {
  const [title, setTitle] = useState("");
  const error = opError?.target === "section:add" ? opError : null;
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        const clean = title.trim();
        if (!clean) return;
        const result = apply([{ op: "add_part", kind: "section", title: clean, route, after: "end" }], "section:add");
        if (result.ok) setTitle("");
      }}
    >
      <div className="flex items-center gap-2">
        <label htmlFor="lab-new-section" className="sr-only">
          Ny sektion
        </label>
        <Input
          id="lab-new-section"
          value={title}
          maxLength={SKETCH_LIMITS.titleChars}
          placeholder="Ny sektion, till exempel Omdömen"
          disabled={locked}
          onChange={(e) => setTitle(e.target.value)}
          className="border-border/80 h-8 border-dashed bg-transparent text-sm dark:bg-transparent"
        />
        <Button type="submit" size="sm" variant="secondary" disabled={locked || !title.trim()}>
          Lägg till
        </Button>
      </div>
      <OpRefusal error={error} onJump={onJump} />
    </form>
  );
}

/** The sketch name in the head: click, Enter or Space edits it in place; Enter or leaving saves, Escape cancels. */
function SketchName({ name, locked, apply, opError, onJump }: {
  name: string;
  locked: boolean;
  apply: SketchBoardProps["apply"];
  opError: LabOpError | null;
  onJump(phase: SketchPhase): void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const editingRef = useRef(false);
  const refocusRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const error = opError?.target === "sketch:name" ? opError : null;
  const editing = draft !== null;

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    } else if (refocusRef.current) {
      refocusRef.current = false;
      buttonRef.current?.focus();
    }
  }, [editing]);

  const finish = (save: boolean, refocus: boolean) => {
    // Enter unmounts the input, which can fire blur as well: only the first finish counts.
    if (!editingRef.current) return;
    editingRef.current = false;
    refocusRef.current = refocus;
    const clean = (draft ?? "").replace(/\s+/g, " ").trim();
    setDraft(null);
    if (save && clean && clean !== name.trim()) apply([{ op: "set_name", name: clean }], "sketch:name");
  };

  return (
    <>
      {editing ? (
        <Input
          ref={inputRef}
          value={draft ?? ""}
          maxLength={SKETCH_LIMITS.titleChars}
          aria-label="Byt namn på skissen"
          placeholder="Namnlös skiss"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => finish(true, false)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              finish(true, true);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              finish(false, true);
            }
          }}
          className="-mx-1.5 h-7 px-1.5 py-0 font-[family-name:var(--font-heading)] text-lg leading-tight font-semibold tracking-tight shadow-none md:text-lg"
        />
      ) : (
        <h3 className="font-[family-name:var(--font-heading)] text-lg leading-tight font-semibold tracking-tight">
          <button
            ref={buttonRef}
            type="button"
            disabled={locked}
            onClick={() => {
              editingRef.current = true;
              setDraft(name.trim());
            }}
            className="group/name hover:bg-foreground/[0.05] focus-visible:ring-ring -mx-1.5 inline-flex max-w-full items-center gap-1.5 rounded-md px-1.5 text-left focus-visible:ring-2 focus-visible:outline-none"
          >
            <span className="sr-only">Byt namn på skissen: </span>
            <span className="truncate">{name.trim() || "Namnlös skiss"}</span>
            <Pencil
              className="text-muted-foreground size-3.5 shrink-0 opacity-0 transition-opacity group-hover/name:opacity-100 group-focus-visible/name:opacity-100 motion-reduce:transition-none"
              aria-hidden="true"
            />
          </button>
        </h3>
      )}
      <OpRefusal error={error} onJump={onJump} className="mt-1" />
    </>
  );
}

function Lane({
  title,
  icon: Icon,
  caption,
  tone = "default",
  action,
  anchor,
  flashing,
  children,
  empty,
}: {
  title: string;
  icon: typeof Globe;
  caption: string;
  tone?: "default" | "amber";
  action?: React.ReactNode;
  anchor: SketchPhase[];
  flashing: boolean;
  children: React.ReactNode;
  empty: string | null;
}) {
  return (
    <section
      data-phase-anchor={anchor.join(" ")}
      aria-label={title}
      className={cn(
        "scroll-mt-4 rounded-xl border px-3 pt-3 pb-2 transition-shadow duration-700",
        tone === "amber" ? "border-brand-amber/35 border-dashed bg-brand-amber/[0.03]" : "border-border/80 bg-card/40",
        flashing && "ring-primary/60 ring-2 duration-150",
      )}
    >
      <header className="flex items-start gap-2 px-1 pb-2">
        <Icon
          className={cn("mt-0.5 size-4 shrink-0", tone === "amber" ? "text-brand-amber" : "text-muted-foreground")}
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <h4 className="text-sm font-medium">{title}</h4>
          <p className="text-muted-foreground text-xs leading-5">{caption}</p>
        </div>
        {action}
      </header>
      {empty ? <p className="text-muted-foreground/80 px-1 pb-2 text-xs">{empty}</p> : children}
    </section>
  );
}

export function SketchBoard(props: SketchBoardProps) {
  const { sketch, locked, activeRoute, apply, opError, onJump } = props;
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [flashing, setFlashing] = useState<SketchPhase | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const route = sketch.routes.some((r) => r.path === activeRoute) ? activeRoute : (sketch.routes[0]?.path ?? "/");
  const sections = useMemo(() => sketchRouteSections(sketch, route), [sketch, route]);
  const loose = useMemo(() => sketchRouteLooseParts(sketch, route).filter((p) => !p.hard), [sketch, route]);
  const site = useMemo(() => sketchSiteParts(sketch).filter((p) => !p.hard), [sketch]);
  const connections = useMemo(() => sketch.parts.filter((p) => p.hard), [sketch]);
  const motionOff = sketch.tokens.motion === "off";
  const lastLog = sketch.log.at(-1) ?? null;

  const handlers: PartHandlers = {
    sketch,
    locked,
    apply,
    onOpen: props.onOpenPart,
    galleryExcluded: props.galleryExcluded,
    onAsk: props.onAskAbout,
    onRemove: (part) => setConfirm({ kind: "part", part, children: sketchChildren(sketch, part.id).length }),
    onJump,
    opError,
    highlight: props.highlight,
    onHighlightDone: props.onHighlightDone,
  };

  // Bring the phase's place on the board into view and light it briefly.
  useEffect(() => {
    if (!props.flash) return;
    const phase = props.flash.phase;
    const el = bodyRef.current?.parentElement?.querySelector<HTMLElement>(`[data-phase-anchor~="${phase}"]`);
    if (!el) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
    el.querySelector<HTMLElement>("input, button")?.focus({ preventScroll: true });
    const show = window.setTimeout(() => setFlashing(phase), 0);
    const hide = window.setTimeout(() => setFlashing(null), 1400);
    return () => {
      window.clearTimeout(show);
      window.clearTimeout(hide);
    };
  }, [props.flash]);

  const undo = props.past.at(-1);
  const redo = props.future[0];
  const decidedColors = [sketch.tokens.primary, sketch.tokens.accent, sketch.tokens.background].filter(
    (c): c is string => Boolean(c),
  );

  return (
    <section aria-label="Skissbordet" className={cn("flex min-h-0 flex-col", props.className)}>
      {/* Head: name, history, style, views */}
      <header className="border-border/70 space-y-4 border-b px-5 pt-3.5 pb-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="min-w-0 flex-[1_1_9rem]">
            <SketchName name={sketch.name} locked={locked} apply={apply} opError={opError} onJump={onJump} />
            <p className="text-muted-foreground text-xs">
              {plural(sketch.routes.length, "sida", "sidor")}, {plural(sketch.parts.length, "del", "delar")}
              {sketch.revision ? `, ändrad ${plural(sketch.revision, "gång", "gånger")}` : ""}
            </p>
          </div>
          <div className="flex items-center gap-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={props.onUndo}
                  disabled={!undo || locked}
                  aria-label={undo ? `Ångra: ${undo.label}` : "Ångra"}
                  className="dark:hover:bg-foreground/[0.07]"
                >
                  <Undo2 aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{undo ? `Ångra: ${undo.label}${undo.by === "alina" ? " (Alina)" : ""}` : "Inget att ångra"}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={props.onRedo}
                  disabled={!redo || locked}
                  aria-label={redo ? `Gör om: ${redo.label}` : "Gör om"}
                  className="dark:hover:bg-foreground/[0.07]"
                >
                  <Redo2 aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{redo ? `Gör om: ${redo.label}` : "Inget att göra om"}</TooltipContent>
            </Tooltip>
            <span className="bg-border mx-1 h-5 w-px" aria-hidden="true" />
            <Button type="button" variant="outline" size="sm" onClick={props.onOpenStyle} className="gap-2">
              <Palette aria-hidden="true" />
              Stil
              {decidedColors.length || sketch.tokens.radius ? (
                <span className="flex items-center gap-0.5" aria-hidden="true">
                  {decidedColors.map((c) => (
                    <span key={c} className="ring-background size-2.5 rounded-full ring-1" style={{ backgroundColor: c }} />
                  ))}
                  {sketch.tokens.radius ? <RadiusGlyph radius={sketch.tokens.radius} className="ml-0.5 size-2.5" /> : null}
                </span>
              ) : null}
            </Button>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Töm skissen"
                  onClick={() => setConfirm({ kind: "clear" })}
                  disabled={locked || (!sketch.parts.length && sketch.routes.length <= 1)}
                  className="text-muted-foreground hover:text-brand-warm dark:hover:bg-foreground/[0.07]"
                >
                  <Eraser aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Töm skissen</TooltipContent>
            </Tooltip>
          </div>
        </div>
        <PhaseStrip phases={props.phases} onJump={onJump} />
        <p role="status" className={cn("text-muted-foreground text-xs leading-5", !locked && "sr-only")}>
          {locked ? SKETCH_LOCKED_TEXT : ""}
        </p>
      </header>

      {/* Pages */}
      <div
        data-phase-anchor="structure"
        className={cn(
          "border-border/70 flex items-center gap-1 overflow-x-auto border-b px-4 py-1.5 transition-shadow duration-700",
          flashing === "structure" && "ring-primary/60 ring-2 ring-inset duration-150",
        )}
      >
        <div role="group" aria-label="Sidor" className="flex items-center gap-1">
          {sketch.routes.map((r) => {
            const active = r.path === route;
            const count = sketch.parts.filter((p) => p.route === r.path).length;
            return (
              <span
                key={r.path}
                className={cn(
                  "group/page inline-flex items-center rounded-md transition-colors",
                  active ? "bg-foreground/[0.07] text-foreground" : "text-muted-foreground hover:text-foreground hover:bg-foreground/[0.04]",
                )}
              >
                <button
                  type="button"
                  aria-pressed={active}
                  onClick={() => props.onActiveRoute(r.path)}
                  className="focus-visible:ring-ring inline-flex items-baseline gap-1.5 rounded-md px-2.5 py-1 text-sm focus-visible:ring-2 focus-visible:outline-none"
                >
                  <span className={cn(active && "font-medium")}>{r.title}</span>
                  <span className="text-muted-foreground font-mono text-[10.5px]">{r.path}</span>
                  {count ? <span className="text-muted-foreground/80 text-[11px] tabular-nums">{count}</span> : null}
                </button>
                {r.path !== "/" && active ? (
                  <button
                    type="button"
                    aria-label={`Ta bort sidan ${r.title}`}
                    disabled={locked}
                    onClick={() => setConfirm({ kind: "route", path: r.path, title: r.title, parts: count })}
                    className="text-muted-foreground hover:text-brand-warm focus-visible:ring-ring mr-1 rounded-sm p-0.5 focus-visible:ring-2 focus-visible:outline-none"
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </button>
                ) : null}
              </span>
            );
          })}
        </div>
        <AddPage
          locked={locked}
          apply={apply}
          opError={opError}
          onJump={onJump}
          onAdded={(path) => props.onActiveRoute(path)}
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-muted-foreground hover:text-foreground ml-auto shrink-0 gap-1.5 dark:hover:bg-foreground/[0.07]"
          onClick={props.onOpenWhole}
          disabled={!sections.length}
        >
          <Layers aria-hidden="true" />
          Visa hela skissen
        </Button>
      </div>
      {opError?.target.startsWith("route:remove") ? (
        <OpRefusal error={opError} onJump={onJump} className="mx-4 mt-2" />
      ) : null}

      {/* The page, top to bottom */}
      <div ref={bodyRef} className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-5 py-5">
        <div className="mx-auto max-w-3xl space-y-6">
          <ol
            aria-label={`Sektioner på ${sketch.routes.find((r) => r.path === route)?.title ?? route}`}
            data-phase-anchor="components"
            className="space-y-3"
          >
            {sections.map((section, index) => (
              <li key={section.id} className="grid grid-cols-[28px_minmax(0,1fr)] gap-3">
                <div className="relative flex justify-center" aria-hidden="true">
                  <span className="border-border bg-background text-muted-foreground relative z-10 mt-3 flex size-7 items-center justify-center rounded-full border font-[family-name:var(--font-heading)] text-xs font-semibold tabular-nums">
                    {index + 1}
                  </span>
                  <span className="bg-border absolute top-3 -bottom-3 left-1/2 w-px -translate-x-1/2" />
                </div>
                <SectionPlate
                  part={section}
                  index={index}
                  sections={sections}
                  handlers={handlers}
                  motionOff={motionOff}
                />
              </li>
            ))}
            <li
              data-phase-anchor="sections"
              className={cn(
                "grid scroll-mt-4 grid-cols-[28px_minmax(0,1fr)] gap-3 rounded-xl transition-shadow duration-700",
                flashing === "sections" && "ring-primary/60 ring-2 ring-offset-4 ring-offset-[hsl(var(--background))] duration-150",
              )}
            >
              <div className="flex justify-center" aria-hidden="true">
                <span className="border-border/80 text-muted-foreground flex size-7 items-center justify-center rounded-full border border-dashed">
                  <Plus className="size-3.5" />
                </span>
              </div>
              <div className="space-y-2 pt-0.5">
                {sections.length === 0 ? (
                  <p className="text-muted-foreground text-sm leading-6">
                    {route === "/"
                      ? "Startsidan är tom. Be Alina om en första sektion, eller skriv in en själv."
                      : "Sidan är tom. Lägg till en sektion här eller be Alina om förslag."}
                  </p>
                ) : null}
                <AddSection locked={locked} route={route} apply={apply} opError={opError} onJump={onJump} />
              </div>
            </li>
          </ol>

          {loose.length ? (
            <Lane
              title="På sidan"
              icon={Layers}
              caption="Delar som hör till sidan men inte sitter i en sektion."
              anchor={[]}
              flashing={false}
              empty={null}
            >
              <ul className="space-y-0.5">
                {loose.map((part) => (
                  <PartTile key={part.id} part={part} siblings={loose} handlers={handlers} motionOff={motionOff} />
                ))}
              </ul>
            </Lane>
          ) : null}

          <Lane
            title="Hela sajten"
            icon={Globe}
            caption="Effekter och funktioner som gäller alla sidor."
            anchor={["effects", "functions"]}
            flashing={flashing === "effects" || flashing === "functions"}
            empty={site.length ? null : "Inget för hela sajten än."}
            action={
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="ghost" size="sm" disabled={locked} className="text-muted-foreground hover:text-foreground -my-1 gap-1.5 dark:hover:bg-foreground/[0.07]">
                    <Sparkles aria-hidden="true" />
                    Lägg till effekt
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-72">
                  <DropdownMenuLabel className="text-muted-foreground text-xs font-normal">
                    Effekter som kan gälla hela sajten
                  </DropdownMenuLabel>
                  {SITE_EFFECTS.map((id) => (
                    <DropdownMenuItem
                      key={id}
                      onSelect={() =>
                        apply(
                          [
                            {
                              op: "add_part",
                              kind: "effect",
                              title: SKETCH_EFFECTS[id].label,
                              route: SKETCH_SITE_ROUTE,
                              effects: [{ id, enabled: true, origin: "added" }],
                            },
                          ],
                          "site:add",
                        )
                      }
                      className="flex-col items-start gap-0.5"
                    >
                      <span>{SKETCH_EFFECTS[id].label}</span>
                      <span className="text-muted-foreground text-xs">{SKETCH_EFFECTS[id].about}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            }
          >
            <ul className="space-y-0.5">
              {site.map((part) => (
                <PartTile key={part.id} part={part} siblings={site} handlers={handlers} motionOff={motionOff} />
              ))}
            </ul>
          </Lane>
          {opError?.target === "site:add" ? <OpRefusal error={opError} onJump={onJump} /> : null}

          <Lane
            title="Kopplingar"
            icon={Cable}
            tone="amber"
            caption="Kopplas in i ett eget steg efter bygget, med ett eget konto hos tjänsten. De stoppar inte designen."
            anchor={["connections"]}
            flashing={flashing === "connections"}
            empty={connections.length ? null : "Inga kopplingar. Betalning, inloggning och liknande hamnar här."}
          >
            <ul className="space-y-0.5">
              {connections.map((part) => (
                <PartTile key={part.id} part={part} siblings={connections} handlers={handlers} motionOff={motionOff} />
              ))}
            </ul>
          </Lane>
        </div>
      </div>

      {/* Foot: latest change, and the real build */}
      <footer className="border-border/70 flex flex-wrap items-center gap-x-4 gap-y-2 border-t px-5 py-2.5">
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={!lastLog}
              className="text-muted-foreground hover:text-foreground focus-visible:ring-ring flex min-w-0 flex-1 items-center gap-2 rounded-md text-left text-xs focus-visible:ring-2 focus-visible:outline-none disabled:cursor-default"
            >
              <History className="size-3.5 shrink-0" aria-hidden="true" />
              {lastLog ? (
                <>
                  <span className="shrink-0">Senast:</span>
                  <span className="text-foreground/85 truncate">{lastLog.label}</span>
                  <ByMarker by={lastLog.by} className="shrink-0" />
                </>
              ) : (
                <span>Inga ändringar än</span>
              )}
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-96 p-0">
            <p className="border-border/70 border-b px-4 py-2.5 text-sm font-medium">Ändringar, senaste först</p>
            <ol className="scrollbar-thin max-h-72 space-y-1.5 overflow-y-auto px-4 py-3">
              {[...sketch.log].reverse().map((entry) => (
                <li key={entry.revision} className="flex items-baseline gap-2 text-xs leading-5">
                  <span className="text-muted-foreground w-6 shrink-0 text-right tabular-nums">{entry.revision}</span>
                  <ByMarker by={entry.by} className="shrink-0 translate-y-[-1px]" />
                  <span className="text-foreground/85">{entry.label}</span>
                </li>
              ))}
            </ol>
          </PopoverContent>
        </Popover>
        <div className="ml-auto flex items-center gap-3">
          {!props.readiness.ready && props.readiness.reason ? (
            <p className="text-muted-foreground max-w-64 text-right text-xs leading-4">{props.readiness.reason}</p>
          ) : null}
          {props.onOpenDirective && <Button type="button" size="sm" onClick={props.onOpenDirective} disabled={!props.readiness.ready} className="gap-1.5">
            <Rocket aria-hidden="true" />
            Starta riktiga sidan
          </Button>}
        </div>
      </footer>

      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm?.kind === "part"
                ? `Ta bort «${confirm.part.title}»?`
                : confirm?.kind === "route"
                  ? `Ta bort sidan ${confirm.title}?`
                  : "Töm skissen?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.kind === "part"
                ? confirm.children
                  ? `${plural(confirm.children, "del", "delar")} i sektionen försvinner också. Du kan ångra.`
                  : "Du kan ångra."
                : confirm?.kind === "route"
                  ? confirm.parts
                    ? `${plural(confirm.parts, "del", "delar")} på sidan försvinner också. Du kan ångra.`
                    : "Sidan är tom. Du kan ångra."
                  : "Alla sidor, delar och stilval försvinner. Samtalet med Alina ligger kvar, och du kan ångra."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Avbryt</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={locked}
              onClick={() => {
                if (!confirm) return;
                if (confirm.kind === "part") {
                  apply([{ op: "remove_part", id: confirm.part.id }], `part:${confirm.part.id}`);
                } else if (confirm.kind === "route") {
                  const result = apply([{ op: "remove_route", path: confirm.path }], `route:remove:${confirm.path}`);
                  if (result.ok) props.onActiveRoute("/");
                } else {
                  props.onClear();
                }
                setConfirm(null);
              }}
            >
              {confirm?.kind === "clear" ? "Töm skissen" : "Ta bort"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
