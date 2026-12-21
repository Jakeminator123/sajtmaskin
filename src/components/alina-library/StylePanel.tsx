"use client";

import { useEffect, useRef, useState } from "react";
import { Moon, Sun, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { LibrarySketch, SketchOp, SketchPhase, SketchTokens } from "@/lib/alina-library/sketch/model";
import { SKETCH_DENSITIES, SKETCH_MOTION_LEVELS, SKETCH_RADII } from "@/lib/alina-library/sketch/model";
import { isSketchColour } from "@/lib/alina-library/sketch/tokens";
import { cn } from "@/lib/utils";
import { FieldLabel, OpRefusal, RadiusGlyph } from "./lab-bits";
import type { LabOpError } from "./lab-state";
import {
  BODY_FONTS,
  COLOR_SWATCHES,
  DENSITY_LABEL,
  HEADING_FONTS,
  MOTION_LABEL,
  RADIUS_LABEL,
  SKETCH_LOCKED_TEXT,
} from "./lab-text";
import type { ApplyResult } from "./use-library-lab";

export const STYLE_TARGET = "style";

/** A row of mutually exclusive choices. Buttons with `aria-pressed`, keyboard by Tab. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  render,
  className,
}: {
  label: string;
  value: T | null;
  options: readonly T[];
  onChange(value: T): void;
  render(value: T): React.ReactNode;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={cn("bg-foreground/[0.05] inline-flex w-full rounded-lg p-0.5", className)}>
      {options.map((option) => {
        const active = option === value;
        return (
          <button
            key={option}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option)}
            className={cn(
              "focus-visible:ring-ring inline-flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors focus-visible:ring-2 focus-visible:outline-none",
              active
                ? "bg-background text-foreground ring-border shadow-xs ring-1"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {render(option)}
          </button>
        );
      })}
    </div>
  );
}

/**
 * One colour: the native picker behind a swatch, a hex field, quick swatches
 * and "Ingen" (not decided). Picking fires often while dragging, so the change
 * is committed when the hand rests.
 */
export function ColorField({
  id,
  label,
  value,
  onCommit,
  allowNone = true,
}: {
  id: string;
  label: string;
  value: string | null;
  onCommit(value: string | null): void;
  allowNone?: boolean;
}) {
  const [draft, setDraft] = useState(value ?? "");
  const [seen, setSeen] = useState(value);
  const timer = useRef<number | null>(null);
  if (seen !== value) {
    setSeen(value);
    setDraft(value ?? "");
  }
  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
  }, []);

  const later = (next: string) => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => onCommit(next), 350);
  };
  const valid = draft === "" || isSketchColour(draft);
  const pickerValue = /^#[0-9a-f]{6}$/i.test(draft) ? draft : "#888888";

  return (
    <div className="space-y-1.5">
      <FieldLabel htmlFor={`${id}-hex`}>{label}</FieldLabel>
      <div className="flex items-center gap-2">
        <label
          className={cn(
            "border-border focus-within:ring-ring relative size-8 shrink-0 cursor-pointer overflow-hidden rounded-md border focus-within:ring-2",
            !value && "bg-[repeating-linear-gradient(45deg,transparent_0_4px,hsl(var(--border))_4px_5px)]",
          )}
          style={value ? { backgroundColor: value } : undefined}
        >
          <span className="sr-only">Välj {label.toLowerCase()} med färgväljaren</span>
          <input
            type="color"
            value={pickerValue}
            onChange={(e) => {
              setDraft(e.target.value);
              later(e.target.value);
            }}
            className="absolute inset-0 cursor-pointer opacity-0"
          />
        </label>
        <input
          id={`${id}-hex`}
          value={draft}
          placeholder="Inte vald"
          spellCheck={false}
          aria-invalid={!valid}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (draft.trim() === (value ?? "")) return;
            if (draft.trim() === "") {
              if (allowNone) onCommit(null);
            } else if (isSketchColour(draft)) onCommit(draft.trim());
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          className="border-input focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-brand-warm h-8 w-24 rounded-md border bg-transparent px-2 font-mono text-xs outline-none focus-visible:ring-[3px]"
        />
        <div className="flex flex-wrap items-center gap-1">
          {COLOR_SWATCHES.map((swatch) => (
            <button
              key={swatch}
              type="button"
              aria-label={`${label}: ${swatch}`}
              aria-pressed={value?.toLowerCase() === swatch}
              onClick={() => onCommit(swatch)}
              className={cn(
                "ring-offset-background focus-visible:ring-ring size-5 rounded-full border border-white/10 ring-offset-2 transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:outline-none motion-reduce:transition-none",
                value?.toLowerCase() === swatch && "ring-foreground/70 ring-2",
              )}
              style={{ backgroundColor: swatch }}
            />
          ))}
          {allowNone && value ? (
            <button
              type="button"
              onClick={() => onCommit(null)}
              className="text-muted-foreground hover:text-foreground focus-visible:ring-ring ml-0.5 rounded px-1 text-[11px] underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:outline-none"
            >
              Ingen
            </button>
          ) : null}
        </div>
      </div>
      {!valid ? <p className="text-brand-warm text-[11px]">Skriv en färg som #2563eb.</p> : null}
    </div>
  );
}

function FontSelect({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: string | null;
  options: readonly string[];
  onChange(value: string | null): void;
}) {
  return (
    <div className="min-w-0 flex-1 space-y-1.5">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <select
        id={id}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value || null)}
        className="border-input focus-visible:border-ring focus-visible:ring-ring/50 dark:bg-input/30 h-8 w-full rounded-md border bg-transparent px-2 text-sm outline-none focus-visible:ring-[3px]"
      >
        <option value="">Låt utseendet välja</option>
        {options.map((font) => (
          <option key={font} value={font}>
            {font}
          </option>
        ))}
        {value && !options.includes(value) ? <option value={value}>{value}</option> : null}
      </select>
    </div>
  );
}

/** The site's soft tokens. Every change is one `set_tokens` step on the undo stack. */
export function StylePanel({
  open,
  onOpenChange,
  sketch,
  locked,
  apply,
  opError,
  onJump,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  sketch: LibrarySketch;
  /** Alina is answering: the choices are shown but cannot be changed. */
  locked: boolean;
  apply(ops: SketchOp[], target: string): ApplyResult;
  opError: LabOpError | null;
  onJump(phase: SketchPhase): void;
}) {
  const tokens = sketch.tokens;
  const set = (patch: Partial<SketchTokens>) => apply([{ op: "set_tokens", tokens: patch }], STYLE_TARGET);
  const error = opError?.target === STYLE_TARGET ? opError : null;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" showCloseButton={false} className="w-full gap-0 p-0 sm:max-w-[400px]">
        <SheetHeader className="border-border/70 flex-row items-start gap-3 border-b px-5 py-4">
          <div className="min-w-0 flex-1 space-y-1">
            <SheetTitle className="font-[family-name:var(--font-heading)] text-lg tracking-tight">Stil för hela sajten</SheetTitle>
            <SheetDescription className="text-xs leading-5">
              Det du inte väljer bestämmer utseendet. En del kan ha egna färger och hörn; de väljs när du visar delen.
            </SheetDescription>
          </div>
          <SheetClose asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Stäng" className="dark:hover:bg-foreground/[0.07]">
              <X aria-hidden="true" />
            </Button>
          </SheetClose>
        </SheetHeader>
        {/* A disabled fieldset disables every control inside it at once. */}
        <fieldset
          disabled={locked}
          className="scrollbar-thin min-w-0 flex-1 space-y-6 overflow-y-auto px-5 py-5"
        >
          <OpRefusal error={error} onJump={onJump} />
          {locked ? <p className="text-muted-foreground text-xs leading-5">{SKETCH_LOCKED_TEXT}</p> : null}
          <div className="space-y-1.5">
            <FieldLabel>Läge</FieldLabel>
            <Segmented
              label="Ljust eller mörkt"
              value={tokens.mode}
              options={["light", "dark"] as const}
              onChange={(mode) => {
                if (mode !== tokens.mode) set({ mode, background: null });
              }}
              render={(mode) =>
                mode === "light" ? (
                  <>
                    <Sun className="size-3.5" aria-hidden="true" />
                    Ljust
                  </>
                ) : (
                  <>
                    <Moon className="size-3.5" aria-hidden="true" />
                    Mörkt
                  </>
                )
              }
            />
          </div>
          <div className="space-y-4">
            <ColorField id="site-primary" label="Huvudfärg" value={tokens.primary} onCommit={(primary) => set({ primary })} />
            <ColorField id="site-accent" label="Accentfärg" value={tokens.accent} onCommit={(accent) => set({ accent })} />
            <ColorField
              id="site-background"
              label="Bakgrund"
              value={tokens.background}
              onCommit={(background) => set({ background })}
            />
          </div>
          <div className="space-y-1.5">
            <FieldLabel>Hörn</FieldLabel>
            <Segmented
              label="Rundade hörn"
              value={tokens.radius}
              options={SKETCH_RADII}
              onChange={(radius) => set({ radius: radius === tokens.radius ? null : radius })}
              render={(radius) => (
                <span className="flex flex-col items-center gap-1 py-0.5">
                  <RadiusGlyph radius={radius} className="size-3.5" />
                  {RADIUS_LABEL[radius]}
                </span>
              )}
            />
          </div>
          <div className="flex gap-3">
            <FontSelect
              id="site-font-heading"
              label="Rubriker"
              value={tokens.fontHeading}
              options={HEADING_FONTS}
              onChange={(fontHeading) => set({ fontHeading })}
            />
            <FontSelect
              id="site-font-body"
              label="Brödtext"
              value={tokens.fontBody}
              options={BODY_FONTS}
              onChange={(fontBody) => set({ fontBody })}
            />
          </div>
          <div className="space-y-1.5">
            <FieldLabel>Luft</FieldLabel>
            <Segmented
              label="Luft mellan delarna"
              value={tokens.density}
              options={SKETCH_DENSITIES}
              onChange={(density) => set({ density: density === tokens.density ? null : density })}
              render={(density) => DENSITY_LABEL[density]}
            />
          </div>
          <div className="space-y-1.5">
            <FieldLabel>Rörelse</FieldLabel>
            <Segmented
              label="Rörelse på hela sajten"
              value={tokens.motion}
              options={SKETCH_MOTION_LEVELS}
              onChange={(motion) => set({ motion })}
              render={(motion) => MOTION_LABEL[motion]}
            />
            <p className="text-muted-foreground text-xs leading-5">
              Av stänger alla effekter utan att ta bort dem. De slås på igen när rörelsen kommer tillbaka.
            </p>
          </div>
        </fieldset>
      </SheetContent>
    </Sheet>
  );
}
