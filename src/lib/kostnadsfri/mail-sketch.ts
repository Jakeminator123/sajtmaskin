import { alinaPlanBuildHints, alinaPlanPartHint, buildAlinaPlan, type AlinaPlanAnswer, type AlinaPlanPartId, type AlinaPlanSite } from "./alina-plan";
import type { QuickDraftSection } from "./quick-site-themed";
import { withoutContacts } from "./contact-details";
import { draftLookLayout, photoSketchTheme, type DraftLookOption } from "./draft-look";
import { applySketchOps, createEmptySketch } from "@/lib/alina-library/sketch/operations";
import { cleanSketchTitle } from "@/lib/alina-library/sketch/sequence";
import { suggestSectionBlocks } from "@/lib/builder/preparation/sketch-sections";

export type Zone = 0 | 1 | 2 | 3 | 4;

/** Where a chosen part the draft lacks goes: at the end of its zone, in the plan's order. */
export const PART_ZONE: Readonly<Record<AlinaPlanPartId, Zone>> = {
  start: 0,
  tjanster: 1,
  utbud: 1,
  sortiment: 1,
  lediga: 1,
  projekt: 1,
  kunder: 1,
  arbetssatt: 2,
  offert: 2,
  bokning: 2,
  omrade: 3,
  hitta: 3,
  "om-oss": 3,
  faq: 3,
  kontakt: 4,
};

/** The instruction for a section of the draft's own that no part covers. */
export const DRAFT_ONLY_SECTION_HINT =
  "The draft's own section with this heading, built out into a real component (a checklist, cards, tabs or a short guide), with content that is true without company facts.";

export type StartPageSection = {
  /** `draft`: a section the company saw in the draft. `part`: a chosen part the draft lacks. */
  source: "draft" | "part";
  /** The draft's kind of section. Absent for a part the draft lacks. */
  kind?: QuickDraftSection["kind"];
  /** The heading on the draft, kept word for word: company or theme text, to be quoted. Absent for a part. */
  heading?: string;
  /** The part of Alina's plan the section is. */
  part?: AlinaPlanPartId;
  /** The part's label as the company saw it on the cube, when its plan has the part. */
  label?: string;
  /** A part every plan includes (locked on the cube: the start page and contact), not one the company picked. */
  always?: true;
  /** The server's instruction for the section. */
  hint: string;
};

export type StartPageFloor = {
  motion?: "off" | "minimal";
  /** The start page's sections, in order: the draft's floor with the chosen parts it lacks. */
  sections: StartPageSection[];
  /** The labels of the parts the company took out on the cube: preselected, then removed. */
  removed: string[];
  /**
   * The labels of every part of the cube's plan the company did not choose,
   * the removed ones among them: the build adds no section for them, not even
   * as a new section of its own (SKISSGOLV2 T3). Empty without a choice.
   */
  unchosen: string[];
};

export type DraftSectionRef = { kind: QuickDraftSection["kind"]; heading?: string; zone: Zone; part: AlinaPlanPartId | null };

export function orderMailSections(draft: readonly DraftSectionRef[], planSite: AlinaPlanSite, answers: ReadonlyArray<AlinaPlanAnswer>, chosen: ReadonlyArray<string>): StartPageFloor {
  const plan = buildAlinaPlan(planSite, answers);
  const chosenIds = alinaPlanBuildHints(planSite, answers, chosen).map((part) => part.id);
  const choiceMade = chosenIds.length > 0;
  const locked = new Set(plan.filter((part) => part.locked).map((part) => part.id));
  // The same mechanism as a choice: the locked parts are in every accepted choice, and in no choice too.
  const picked = choiceMade ? chosenIds : [...locked];
  const pickedSet = new Set(picked);
  const removedParts = new Set(choiceMade
    ? plan.filter((part) => part.selected && !pickedSet.has(part.id)).map((part) => part.id)
    : []);
  const labels = new Map(plan.map((part) => [part.id, part.label]));

  const draftParts = new Set(draft.flatMap((section) => (section.part ? [section.part] : [])));
  const sections: Array<StartPageSection & { zone: Zone }> = draft
    .filter((section) => !section.part || !removedParts.has(section.part))
    .map((section) => ({
      source: "draft" as const,
      kind: section.kind,
      ...(section.heading !== undefined && { heading: section.heading }),
      ...(section.part && { part: section.part }),
      ...(section.part && labels.has(section.part) && { label: labels.get(section.part) }),
      hint: section.part ? alinaPlanPartHint(section.part) : DRAFT_ONLY_SECTION_HINT,
      zone: section.zone,
    }));

  // A chosen part the draft lacks goes at the end of its zone, in the plan's order.
  for (const id of picked) {
    const part = id as AlinaPlanPartId;
    if (draftParts.has(part)) continue;
    const zone = PART_ZONE[part];
    const at = sections.findIndex((section) => section.zone > zone);
    const entry = {
      source: "part" as const, part, label: labels.get(part), hint: alinaPlanPartHint(part), zone,
      ...(locked.has(part) && { always: true as const }),
    };
    if (at === -1) sections.push(entry);
    else sections.splice(at, 0, entry);
  }

  return {
    sections: sections.map(({ zone: _zone, ...section }) => section),
    removed: plan.filter((part) => removedParts.has(part.id)).map((part) => part.label),
    unchosen: choiceMade ? plan.filter((part) => !part.locked && !pickedSet.has(part.id)).map((part) => part.label) : [],
  };
}

/** The cube, the project and the free first build use exactly the same ordered sections.
 * Recreate from the server's own plan on submission. No customer HTML or executable code. */
export function mailSketch(floor: StartPageFloor, name: string, look?: DraftLookOption, template?: string) {
  const sketch = createEmptySketch(withoutContacts(name));
  const photo = photoSketchTheme(template);
  if (photo) {
    const { background, primary, accent, fontHeading } = photo;
    sketch.tokens = { ...sketch.tokens, background, primary, accent, fontHeading };
  }
  if (floor.motion) sketch.tokens.motion = floor.motion;
  const colors = look?.colours;
  if (colors) sketch.tokens = { ...sketch.tokens, primary: colors.deep, accent: colors.accent, background: colors.paper };
  const result = applySketchOps(sketch, floor.sections.map((section) => ({
    op: "add_part", kind: "section", slot: section.part ?? null,
    ...(floor.motion === "minimal" && { effects: [{ id: "scroll-reveal" as const, origin: "added" as const }] }),
    ...(section.kind === "hero" && look && draftLookLayout(look.look) === 1 && {
      tokens: { background: look.colours.deep, primary: look.colours.paper },
    }),
    title: cleanSketchTitle(withoutContacts(section.heading ?? "")) || section.label || (section.kind === "hero" ? "Startsida" : "Erbjudande"),
  })), "alina");
  // Never publish a partial page if a future template exceeds the sketch limits.
  if (result.failed) return null;
  // Infer from the plan's roles. A headline such as "Priser" must not replace the hero.
  const projected = suggestSectionBlocks({
    ...result.sketch,
    parts: result.sketch.parts.map((part, index) => ({ ...part, title: floor.sections[index]?.label || "Avsnitt" })),
  });
  return { ...projected, parts: projected.parts.map((part, index) => ({
    ...part, title: result.sketch.parts[index].title,
    ...(look && floor.sections[index]?.kind === "hero" && { heroLayout: draftLookLayout(look.look) }),
  })) };
}
