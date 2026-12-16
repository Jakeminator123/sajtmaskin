import type { LibrarySketch, SketchPart } from "@/lib/alina-library/sketch/model";
import { applySketchOp, createEmptySketch } from "@/lib/alina-library/sketch/operations";
import type { LibraryItemRef } from "@/lib/alina-library/contract";
import type { RegistryChoiceId } from "@/lib/openclaw/registry-choice";
import { normalizeDesignTheme, resolveThemePalette } from "@/lib/builder/theme-presets";
import type { PreparationBasisV1 } from "./types";
import { GALLERY_ID, sketchContent } from "./sketch-content";

type Section = Pick<SketchPart, "title" | "slot" | "note" | "kind">;

/** Only bundled, typed registry items can be suggested without an external lookup. */
function localBlock(part: Section, first: boolean): RegistryChoiceId | null {
  if (part.slot === "faq" || /^(faq|vanliga frågor)/iu.test(part.title)) return "@sajtmaskin/faq-accordion";
  if (/^(pris(er|lista|paket)?|pricing)(\s|$)/iu.test(part.title)) return "@sajtmaskin/pricing-section";
  if (/^(lunchmeny|middagsmeny|matmeny|restaurangmeny)/iu.test(part.title)) return "@sajtmaskin/restaurant-menu-list";
  if (part.slot === "start" || (!part.slot && first && sectionLayout(part) === "kort")) return "@sajtmaskin/saas-hero";
  return null;
}

export function blockRef(id: string): LibraryItemRef {
  const [registry, name] = id.split("/");
  return { registry, name };
}

/** Do not silently drop a customer's explicit source, or send it against a deselection. */
export function galleryConflict(sketch: LibrarySketch | null | undefined, excluded?: readonly string[]) {
  if (!sketch || !excluded?.includes(GALLERY_ID)) return null;
  // A general-purpose Card or BentoGrid remains usable without the excluded viewer.
  const conflicts = sketch.parts.filter((part) => part.source &&
    /(?:^|[-_])(?:gallery|lightbox)(?:[-_0-9]|$)/iu.test(part.source.name));
  if (!conflicts.length) return null;
  return {
    ids: conflicts.map((part) => part.id),
    customerText: `Bildgalleri är bortvalt. Ta bort byggblocket i «${conflicts[0].title}» eller välj bildgalleri under Funktioner och utseende.`,
  };
}

/** A local layout is also a build instruction. It never orders an integration or implies library evidence. */
export function sectionLayout(part: Section, galleryExcluded = false) {
  const content = sketchContent(part);
  if (content === "gallery") return galleryExcluded ? "textkort" : "bildrutnät";
  if (content === "contact" || part.slot === "kontakt" || /boka visning/iu.test(part.title)) return "kontakt";
  return "kort";
}

export function sectionInstruction(part: SketchPart, galleryExcluded = false): string {
  const layout = sectionLayout(part, galleryExcluded);
  if (layout === "textkort") return "Use a text-only shadcn Card.";
  return layout === "bildrutnät" ? "Responsive image grid with shadcn Card. Only use approved images or labelled examples."
    : layout === "kontakt" ? "Use a shadcn Card and Button for the confirmed contact details and action."
    : "Use shadcn Card for grouped content, adapting the number of cards to the available facts.";
}

export function sketchPalette(basis: Pick<PreparationBasisV1, "theme" | "choices">, mode = basis.choices.colorMode) {
  const palette = resolveThemePalette(normalizeDesignTheme(basis.theme.designThemePreset), mode);
  if (palette) return { primary: palette.primary, accent: palette.accent, background: palette.background };
  const colors = basis.theme.themeColors;
  return colors ? { primary: colors.primary, accent: colors.accent } : {};
}

export function initialSketch(basis: Pick<PreparationBasisV1, "theme" | "choices"> | null, name?: string) {
  const sketch = createEmptySketch(name);
  if (!basis) return sketch;
  const choice = basis.choices.colorMode;
  const mode = choice === "light" || choice === "dark" ? choice : sketch.tokens.mode;
  return { ...sketch, tokens: { ...sketch.tokens, mode, ...sketchPalette(basis, mode) } };
}

/** Only fill new sections. A customer's removed source must stay removed on subsequent turns. */
export function suggestSectionBlocks(sketch: LibrarySketch, previous?: LibrarySketch | null): LibrarySketch {
  const known = new Set(previous?.parts.map((p) => p.id));
  const hasChildBlock = new Set(sketch.parts.filter((p) => p.source).map((p) => p.parentId));
  const opening = sketch.parts.find((p) => p.route === "/" && p.kind === "section");
  let next = sketch;
  for (const part of sketch.parts) {
    if (known.has(part.id) || part.kind !== "section" || part.source || hasChildBlock.has(part.id)) continue;
    if (part.effects.some((effect) => effect.origin === "source")) continue;
    const block = localBlock(part, part === opening);
    if (!block) continue;
    const result = applySketchOp(next, { op: "update_part", id: part.id, source: blockRef(block) }, "alina");
    if (result.ok) next = result.sketch;
  }
  return next;
}
