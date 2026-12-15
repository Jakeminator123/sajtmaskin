import type { LibrarySketch, SketchPart } from "@/lib/alina-library/sketch/model";
import { MAX_INIT_DOSSIER_IDS, type InitBuildChoices } from "@/lib/builder/init-build-choices";
import { uWordRegex } from "@/lib/utils/unicode-word-boundary";

export const GALLERY_ID = "gallery-lightbox";
export type SketchContent = "gallery" | "contact";

// Narrower than the placement vocabulary. "Portfolio" or "Tidigare arbeten"
// can be a list of projects. A link to a gallery is not the gallery either.
const gallery = uWordRegex(String.raw`(?:(?:bild|foto)[-\s]?)?galleri(?:et|er|erna)?|gallery|galleries|lightbox|bildvisning(?:en)?`);
const reference = uWordRegex(String.raw`utan|inget|ingen|inga|inte|ej|no|without|skip|länk(?:a|en|ar)?\s+(?:vidare\s+)?till|link to|knapp till|bortvalt`);
const contact = /^(?:kontakt(?:a (?:oss|mig)|uppgifter)?|contact(?: us| me)?|hör av dig)(?:\s|$|[.,!?:–—-])/iu;

/** A check of the promised content, never authority to order a function. */
export function sketchContent(part: Pick<SketchPart, "kind" | "title" | "note">): SketchContent | undefined {
  if (part.kind !== "section" && part.kind !== "component") return;
  if (contact.test(part.title.trim())) return "contact";
  for (const text of [part.title, part.note]) {
    if (!text) continue;
    const match = gallery.exec(text);
    // "Utan bildgalleri" rules it out. "Bildgalleri utan bildtexter" still asks for pictures.
    if (match && !reference.test(text.slice(0, match.index))) return "gallery";
  }
}

export function offerGallery(sketch: LibrarySketch | null | undefined, choices: InitBuildChoices): boolean {
  return Boolean(sketch && !choices.dossierIds?.includes(GALLERY_ID) && !choices.excludedDossierIds?.includes(GALLERY_ID)
    && (choices.dossierIds?.length ?? 0) < MAX_INIT_DOSSIER_IDS
    && !sketch.parts.some((part) => part.capabilityId === GALLERY_ID)
    && sketch.parts.some((part) => sketchContent(part) === "gallery"));
}
