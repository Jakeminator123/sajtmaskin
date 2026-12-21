import { z } from "zod/v4";
import { SKETCH_LIMITS } from "@/lib/alina-library/sketch/model";
import { cleanSketchTitle } from "@/lib/alina-library/sketch/sequence";
import { withoutContacts } from "./contact-details";
import type { StartPageFloor } from "./mail-sketch";

/** Only data a visitor can change. Block references and section order always come from the server. */
export const sketchEditsSchema = z.object({
  headings: z.array(z.object({
    key: z.string().regex(/^[a-z0-9-]{1,60}$/),
    title: z.string().trim().min(1).max(SKETCH_LIMITS.titleChars),
  }).strict()).max(SKETCH_LIMITS.sectionsPerRoute).optional(),
  motion: z.enum(["off", "minimal"]).optional(),
}).strict();

export type SketchEdits = z.infer<typeof sketchEditsSchema>;

/** A part can move when Alina changes the plan. Its identity must not follow the row number. */
export function sectionKeys(floor: StartPageFloor) {
  const counts = new Map<string, number>();
  return floor.sections.map(({ part, kind }) => {
    const group = [kind ?? "part", part].filter(Boolean).join("-");
    const count = (counts.get(group) ?? 0) + 1;
    counts.set(group, count);
    return group + "-" + count;
  });
}

export function visibleEdits(floor: StartPageFloor, edits?: SketchEdits): SketchEdits | undefined {
  const keys = new Set(sectionKeys(floor));
  const headings = edits?.headings?.flatMap(({ key, title }) => {
    const text = cleanSketchTitle(withoutContacts(title));
    return text && keys.delete(key) ? [{ key, title: text }] : [];
  });
  if (!headings?.length && !edits?.motion) return undefined;
  return { ...(headings?.length && { headings }), ...(edits?.motion && { motion: edits.motion }) };
}

export function applyMailEdits(floor: StartPageFloor, edits?: SketchEdits): StartPageFloor {
  const clean = visibleEdits(floor, edits);
  if (!clean) return floor;
  const keys = sectionKeys(floor);
  const titles = new Map(clean.headings?.map(({ key, title }) => [key, title]));
  return {
    ...floor,
    ...(clean.motion && { motion: clean.motion }),
    sections: floor.sections.map((section, index) => {
      const title = titles.get(keys[index]);
      return title ? { ...section, heading: title } : section;
    }),
  };
}
