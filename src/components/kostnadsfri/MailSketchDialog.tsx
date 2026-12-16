"use client";

import { SketchSite } from "@/components/alina-library/SketchSite";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { AlinaPlanAnswer, AlinaPlanSite } from "@/lib/kostnadsfri/alina-plan";
import type { DraftLookOption } from "@/lib/kostnadsfri/draft-look";
import { mailSketch, orderMailSections, type DraftSectionRef } from "@/lib/kostnadsfri/mail-sketch";

export function MailSketchDialog({ name, sections, site, answers, chosen, look, styleLabel, onClose, children }: {
  name: string; sections: DraftSectionRef[]; site: AlinaPlanSite; answers: AlinaPlanAnswer[];
  chosen: string[]; look?: DraftLookOption; styleLabel?: string; onClose(): void; children: React.ReactNode;
}) {
  const sketch = mailSketch(orderMailSections(sections, site, answers, chosen), name, look);
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[94dvh] overflow-y-auto sm:max-w-3xl">
      <DialogTitle>Din skiss för {name}</DialogTitle>
      <DialogDescription>Välj sektioner och se hur sidan ändras. Text och bilder är exempel.
        {styleLabel && ` Bygget får stilen ${styleLabel}.`}</DialogDescription>
      <div className="rounded-lg bg-zinc-950 p-3 text-white">{children}</div>
      {sketch ? <SketchSite sketch={sketch} /> : <p>Alla delar ryms inte i vyn. Dina val finns kvar.</p>}
    </DialogContent>
  </Dialog>;
}
