"use client";

import { useMemo, useState } from "react";
import { SketchSite, type SectionExample } from "@/components/alina-library/SketchSite";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { SKETCH_LIMITS } from "@/lib/alina-library/sketch/model";
import type { AlinaStyle } from "@/lib/kostnadsfri/alina-style";
import type { AlinaStart } from "@/lib/kostnadsfri/alina-questions";
import { withoutContacts } from "@/lib/kostnadsfri/contact-details";
import type { AlinaAnswerDraft } from "./alina-cube";
import type { AlinaPlanSite } from "@/lib/kostnadsfri/alina-plan";
import { photoSketchTheme, withDraftLook, type DraftLookOption } from "@/lib/kostnadsfri/draft-look";
import { renderThemedSketchArt, type ThemedQuickSite } from "@/lib/kostnadsfri/quick-site-themed";
import { mailSketch, orderMailSections, type DraftSectionRef } from "@/lib/kostnadsfri/mail-sketch";
import { applyMailEdits, sectionKeys, visibleEdits, type SketchEdits } from "@/lib/kostnadsfri/sketch-edits";
import { cn } from "@/lib/utils";

interface MailSketchProps {
  name: string;
  sections: DraftSectionRef[];
  site: AlinaPlanSite;
  answers: AlinaAnswerDraft[];
  start: AlinaStart;
  chosen: string[];
  mobile?: boolean;
  disabled: boolean;
  themed?: ThemedQuickSite;
  look?: DraftLookOption;
  style?: AlinaStyle;
  edits?: SketchEdits;
  onChange(edits?: SketchEdits): void;
}

export function MailSketch({
  name, sections, site, answers, start, chosen, look, themed, mobile, disabled, style, edits, onChange,
}: MailSketchProps) {
  const [editing, setEditing] = useState<{ key: string; title: string }>();
  const floor = orderMailSections(sections, site, answers, chosen);
  const keys = sectionKeys(floor);
  const hasOffer = floor.sections.some((section) => section.kind === "offer");
  const art = useMemo(() => themed ? renderThemedSketchArt(withDraftLook(themed, look?.look)) : undefined,
    [themed, look]);
  const sketch = mailSketch(applyMailEdits(floor, edits), name, look, style ? undefined : site.template);
  if (!sketch) return <p role="status">Alla delar ryms inte i vyn. Dina val finns kvar.</p>;
  const answer = (id: string) => {
    const value = answers.find((item) => item.questionId === id && !item.skipped);
    return value ? withoutContacts(value.text ?? value.label) || undefined : undefined;
  };
  const offerings = start.questions.find((item) => item.id === "focus")?.choices
    .filter(({ id }) => id.startsWith("offering-")).map(({ label }) => label);
  const local = [start.intro.categoryLabel, start.intro.place].filter(Boolean).join(" · ");
  const examples: Record<string, SectionExample> = {};
  const photos = start.planPhotos;
  sketch.parts.forEach((part, index) => {
    const section = floor.sections[index];
    if (section?.kind === "hero") examples[part.id] = { description: answer("focus") ?? local, action: answer("action"), art: hasOffer ? art : undefined };
    if (section?.kind === "offer" && offerings?.length) examples[part.id] = { items: offerings };
    if (section?.kind === "about") examples[part.id] = { description: answer("edge") ?? local };
    if (part.slot === "omrade" || part.slot === "hitta") examples[part.id] = { description: start.intro.place ?? undefined };
    if (part.slot === "offert") examples[part.id] = { action: "Be om offert" };
    if (part.slot === "bokning") examples[part.id] = { action: "Boka tid" };
    if (photos) {
      const detail = hasOffer ? section?.kind === "offer" : part.slot === "kontakt";
      const photo = section?.kind === "hero"
        ? { ...photos.hero, placement: photoSketchTheme(site.template)?.placement }
        : detail ? photos.detail : undefined;
      if (photo) examples[part.id] = { ...examples[part.id], photo };
    }
  });
  const updated = editing && visibleEdits(floor, { headings: [editing] })?.headings?.[0];
  return (
    <div className={cn("mx-auto flex min-h-0 w-full min-w-0 flex-col gap-2", mobile && "max-w-[390px]")}>
      <div className="flex flex-wrap items-center justify-between gap-1 px-1">
        <h2 className="truncate text-sm font-medium">
          Din skiss{style && <span className="text-zinc-400"> · {style.label}</span>}
        </h2>
        <label className="flex items-center gap-1.5 text-xs text-zinc-300">
          Rörelse
          <select className="rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-zinc-100"
            value={edits?.motion ?? ""} disabled={disabled}
            onChange={(event) => {
              const motion = event.target.value;
              onChange({ ...edits, motion: motion === "minimal" || motion === "off" ? motion : undefined });
            }}>
            <option value="">Alina väljer</option>
            <option value="off">Ingen</option>
            <option value="minimal">Lätt intoning</option>
          </select>
        </label>
      </div>
      <SketchSite fill styleChoice={style?.id} sketch={sketch} examples={examples} onEdit={disabled ? undefined : (part) => {
        const key = keys[sketch.parts.indexOf(part)];
        if (key) setEditing({ key, title: part.title });
      }} />
      {photos?.note && <p className="px-1 text-xs text-zinc-400">{photos.note}</p>}
      <p className="px-1 text-xs text-zinc-400 max-md:sr-only">
        Ändra rubriker i skissen. Välj innehåll och färger med Alina. Bilder och texter är exempel.
      </p>
      {editing && (
        <Dialog open onOpenChange={(open) => { if (!open) setEditing(undefined); }}>
          <DialogContent>
            <DialogTitle>Ändra rubrik</DialogTitle>
            <DialogDescription>Rubriken följer med till bygget. Spara kontaktuppgifter i byggaren.</DialogDescription>
            <form className="space-y-4" onSubmit={(event) => {
              event.preventDefault();
              if (!updated || disabled || updated.title !== editing.title.trim()) return;
              const other = edits?.headings?.filter(({ key }) => key !== updated.key) ?? [];
              onChange({ ...edits, headings: [...other, updated] });
              setEditing(undefined);
            }}>
              <input aria-label="Rubrik" className="w-full rounded-lg border bg-transparent p-3" autoFocus
                maxLength={SKETCH_LIMITS.titleChars} value={editing.title}
                onChange={(event) => setEditing({ ...editing, title: event.target.value })} />
              {editing.title.trim() && updated?.title !== editing.title.trim() && (
                <p role="alert" className="text-sm">Ta bort kontaktuppgifter eller dubbla mellanslag.</p>
              )}
              <Button type="submit" disabled={disabled || !updated || updated.title !== editing.title.trim()}>
                Spara rubrik
              </Button>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
