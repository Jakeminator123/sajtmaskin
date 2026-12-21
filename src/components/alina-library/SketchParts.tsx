"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Eye, MessageCircleQuestion, Pencil, Trash2, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { LibrarySketch, SketchOp, SketchPart, SketchPhase } from "@/lib/alina-library/sketch/model";
import { SKETCH_EFFECTS, SKETCH_LIMITS } from "@/lib/alina-library/sketch/model";
import { sectionLayout } from "@/lib/builder/preparation/sketch-sections";
import { cn } from "@/lib/utils";
import { ByMarker, KIND_ICON, KindLabel, OpRefusal, SourceChip, TokenDots } from "./lab-bits";
import type { LabOpError } from "./lab-state";
import { moveTarget } from "./placement";
import type { ApplyResult } from "./use-library-lab";

export function partTarget(id: string): string {
  return `part:${id}`;
}

/** Everything a part on the board needs to act. */
export interface PartHandlers {
  galleryExcluded?: boolean;
  sketch: LibrarySketch;
  /** Alina is answering: parts can be looked at and asked about, not changed. */
  locked: boolean;
  apply(ops: SketchOp[], target: string): ApplyResult;
  onOpen(partId: string): void;
  onAsk?(part: SketchPart): void;
  onRemove(part: SketchPart): void;
  onJump(phase: SketchPhase): void;
  opError: LabOpError | null;
  highlight: string | null;
  onHighlightDone(partId: string): void;
}

function IconAction({
  icon: Icon,
  label,
  onClick,
  disabled,
  tone = "default",
}: {
  icon: LucideIcon;
  label: string;
  onClick(): void;
  disabled?: boolean;
  tone?: "default" | "danger";
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
          className={cn(
            "text-muted-foreground hover:text-foreground hover:bg-foreground/[0.07]",
            tone === "danger" && "hover:text-brand-warm",
          )}
        >
          <Icon aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

function PartActions({
  part,
  siblings,
  handlers,
}: {
  part: SketchPart;
  siblings: SketchPart[];
  handlers: PartHandlers;
}) {
  const up = moveTarget(siblings, part.id, "up");
  const down = moveTarget(siblings, part.id, "down");
  const move = (after: string | null) => {
    if (after !== null) handlers.apply([{ op: "move_part", id: part.id, after }], partTarget(part.id));
  };
  return (
    <div
      className="flex shrink-0 items-center gap-0.5 opacity-70 transition-opacity group-focus-within/part:opacity-100 group-hover/part:opacity-100"
      role="group"
      aria-label={`Åtgärder för «${part.title}»`}
    >
      <IconAction icon={Eye} label={`Visa «${part.title}»`} onClick={() => handlers.onOpen(part.id)} />
      {siblings.length > 1 ? (
        <>
          <IconAction icon={ArrowUp} label="Flytta upp" disabled={up === null || handlers.locked} onClick={() => move(up)} />
          <IconAction icon={ArrowDown} label="Flytta ner" disabled={down === null || handlers.locked} onClick={() => move(down)} />
        </>
      ) : null}
      {handlers.onAsk && <IconAction icon={MessageCircleQuestion} label="Fråga Alina om delen" onClick={() => handlers.onAsk?.(part)} />}
      <IconAction
        icon={Trash2}
        label={`Ta bort «${part.title}»`}
        tone="danger"
        disabled={handlers.locked}
        onClick={() => handlers.onRemove(part)}
      />
    </div>
  );
}

function InlineTitle({
  part,
  handlers,
  className,
}: {
  part: SketchPart;
  handlers: PartHandlers;
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(part.title);
  const cancelled = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  const commit = () => {
    setEditing(false);
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    const title = value.trim();
    if (title && title !== part.title) {
      handlers.apply([{ op: "update_part", id: part.id, title }], partTarget(part.id));
    }
  };

  if (editing) {
    return (
      <input
        ref={inputRef}
        value={value}
        maxLength={SKETCH_LIMITS.titleChars}
        aria-label="Nytt namn på delen"
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === "Escape") {
            e.preventDefault();
            cancelled.current = true;
            e.currentTarget.blur();
          }
        }}
        className={cn(
          "border-ring bg-background ring-ring/40 -mx-1 w-full min-w-0 rounded-md border px-1 outline-none focus-visible:ring-[3px]",
          className,
        )}
      />
    );
  }
  return (
    <button
      type="button"
      disabled={handlers.locked}
      onClick={() => {
        setValue(part.title);
        setEditing(true);
      }}
      aria-label={`Byt namn på «${part.title}»`}
      className={cn(
        "group/title hover:decoration-muted-foreground/60 focus-visible:ring-ring -mx-1 inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md px-1 text-left decoration-transparent underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:outline-none",
        className,
      )}
    >
      <span className="truncate">{part.title}</span>
      <Pencil
        className="text-muted-foreground size-3 shrink-0 opacity-0 transition-opacity group-hover/title:opacity-100 group-focus-visible/title:opacity-100"
        aria-hidden="true"
      />
    </button>
  );
}

function EffectSwitches({ part, handlers, motionOff }: { part: SketchPart; handlers: PartHandlers; motionOff: boolean }) {
  if (!part.effects.length) return null;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Effekter">
      {part.effects.map((effect) => {
        const def = SKETCH_EFFECTS[effect.id];
        const id = `fx-${part.id}-${effect.id}`;
        return (
          <li
            key={effect.id}
            title={def.about}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border py-0.5 pr-2.5 pl-1 text-xs transition-colors",
              effect.enabled && !motionOff
                ? "border-primary/30 bg-primary/[0.07] text-foreground/90"
                : "border-border text-muted-foreground",
            )}
          >
            <Switch
              id={id}
              size="sm"
              checked={effect.enabled}
              disabled={handlers.locked}
              onCheckedChange={(enabled) =>
                handlers.apply([{ op: "set_effect", partId: part.id, effect: effect.id, enabled }], partTarget(part.id))
              }
            />
            <label htmlFor={id} className="cursor-pointer select-none">
              {def.label}
            </label>
          </li>
        );
      })}
    </ul>
  );
}

function usePartHighlight(part: SketchPart, handlers: PartHandlers) {
  const ref = useRef<HTMLElement | null>(null);
  const lit = handlers.highlight === part.id;
  const { onHighlightDone } = handlers;
  useEffect(() => {
    if (!lit) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    ref.current?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
    const timer = window.setTimeout(() => onHighlightDone(part.id), 1600);
    return () => window.clearTimeout(timer);
  }, [lit, part.id, onHighlightDone]);
  return { ref, lit };
}

/** A part inside a section, or in one of the lanes: one compact row. */
export function PartTile({
  part,
  siblings,
  handlers,
  motionOff,
}: {
  part: SketchPart;
  siblings: SketchPart[];
  handlers: PartHandlers;
  motionOff: boolean;
}) {
  const { ref, lit } = usePartHighlight(part, handlers);
  const Icon = KIND_ICON[part.kind];
  const error = handlers.opError?.target === partTarget(part.id) ? handlers.opError : null;
  return (
    <li
      ref={(el) => {
        ref.current = el;
      }}
      data-part={part.id}
      className={cn(
        "group/part rounded-lg px-2.5 py-2 transition-[background-color,box-shadow] duration-700",
        "hover:bg-muted/50 focus-within:bg-muted/50",
        lit && "ring-primary/70 bg-primary/[0.06] ring-2 duration-150",
      )}
    >
      <div className="flex items-start gap-2.5">
        <Icon className="text-muted-foreground mt-[3px] size-3.5 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <InlineTitle part={part} handlers={handlers} className="text-[13px] font-medium" />
            <ByMarker by={part.addedBy} />
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <KindLabel kind={part.kind} hard={part.hard} className="text-[11px]" />
            {part.source ? <SourceChip source={part.source} /> : null}
            <TokenDots tokens={part.tokens} />
          </div>
          <EffectSwitches part={part} handlers={handlers} motionOff={motionOff} />
          {part.note ? <p className="text-muted-foreground line-clamp-2 text-xs leading-5">{part.note}</p> : null}
        </div>
        <PartActions part={part} siblings={siblings} handlers={handlers} />
      </div>
      {error ? <OpRefusal error={error} onJump={handlers.onJump} className="mt-2" /> : null}
    </li>
  );
}

/** A section on the page spine, with what sits inside it. */
export function SectionPlate({
  part,
  index,
  sections,
  handlers,
  motionOff,
}: {
  part: SketchPart;
  index: number;
  sections: SketchPart[];
  handlers: PartHandlers;
  motionOff: boolean;
}) {
  const { ref, lit } = usePartHighlight(part, handlers);
  const children = handlers.sketch.parts.filter((p) => p.parentId === part.id);
  const error = handlers.opError?.target === partTarget(part.id) ? handlers.opError : null;
  return (
    <article
      ref={(el) => {
        ref.current = el;
      }}
      data-part={part.id}
      aria-label={`Sektion ${index + 1}: ${part.title}`}
      className={cn(
        "group/part bg-card border-border relative rounded-xl border transition-[border-color,box-shadow] duration-700",
        "hover:border-foreground/20 focus-within:border-foreground/20",
        lit && "ring-primary/70 border-primary/50 ring-2 duration-150",
      )}
    >
      <header className="flex flex-wrap items-start gap-2 px-4 pt-3">
        <div className="min-w-0 flex-[1_1_10rem] space-y-0.5">
          <div className="flex items-center gap-2">
            <KindLabel kind="section" className="text-[11px]" />
            <ByMarker by={part.addedBy} />
            {part.slot ? <span className="text-muted-foreground/80 text-[11px]">i planen: {part.slot}</span> : null}
          </div>
          <h4 className="min-w-0 font-[family-name:var(--font-heading)] text-[15px] leading-snug font-semibold tracking-tight">
            <InlineTitle part={part} handlers={handlers} />
          </h4>
        </div>
        <PartActions part={part} siblings={sections} handlers={handlers} />
      </header>
      <div className="space-y-2.5 px-4 pt-1.5 pb-3.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {part.source ? (
            <SourceChip source={part.source} />
          ) : (
            <span className="text-muted-foreground text-[11px]">shadcn · {sectionLayout(part, handlers.galleryExcluded)}</span>
          )}
          <TokenDots tokens={part.tokens} />
        </div>
        {part.note ? <p className="text-muted-foreground line-clamp-2 text-xs leading-5">{part.note}</p> : null}
        <EffectSwitches part={part} handlers={handlers} motionOff={motionOff} />
        {children.length ? (
          <ul
            aria-label={`I sektionen ${part.title}`}
            className="border-border/70 bg-background/50 -mx-1 space-y-0.5 rounded-lg border p-1"
          >
            {children.map((child) => (
              <PartTile key={child.id} part={child} siblings={children} handlers={handlers} motionOff={motionOff} />
            ))}
          </ul>
        ) : null}
        {error ? <OpRefusal error={error} onJump={handlers.onJump} /> : null}
      </div>
    </article>
  );
}
