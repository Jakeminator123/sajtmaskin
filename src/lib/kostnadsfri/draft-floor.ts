/**
 * Skissens sektioner som golv för kampanjens första bygge (ägarbeslut
 * 2026-12-10, SKISSGOLV): «Även då ska skissen vara just en skiss. Den sajt som
 * byggs ska likna den mycket, men vara betydligt mer avancerad och djupgående
 * än skissen.»
 *
 * Varje sektion kunden såg i skissen står på startsidan, i skissens ordning.
 * Enda undantaget är en sektion vars del i Alinas plan kunden själv bockade ur
 * på kuben. Delar kunden valt som skissen saknar läggs in som egna sektioner
 * där de hör hemma. Kopplingen skissektion ↔ del är fasta tabeller per tema,
 * undertyp och sektionsslag nedan: struktur, inga ordlistor och ingen
 * textmatchning. Ingen del får två sektioner. Testet låser kopplingen för varje
 * tema och undertyp efter vad skissens sektion visar.
 *
 * Kuben visar det som byggs (samordnarens beslut 2026-12-10, SKISSGOLV2): en
 * del som skissen har en sektion för är förvald på kuben (`alinaPlanSiteFor`),
 * och att bocka ur den tar bort sektionen som vilken del som helst.
 *
 * Gäller sektioner och ordning också när kunden valt en annan stil än «Som
 * skissen»; utseendet följer då stilvalet (`campaign-first-build.ts`).
 */
import { applyMailEdits, type SketchEdits } from "./sketch-edits";
import type { AlinaPlanAnswer, AlinaPlanPartId, AlinaPlanSite } from "./alina-plan";
import { mailSketch, orderMailSections, type DraftSectionRef, type StartPageFloor, type Zone } from "./mail-sketch";
import { draftLookOptions, type DraftLookId } from "./draft-look";
import { QUICK_THEMES } from "./quick-site-themes";
import { photoOfferHeading, type QuickSite } from "./quick-site";
import { quickDraftSections, type QuickDraftSection, type ThemedQuickSite } from "./quick-site-themed";
import type { QuickThemeId } from "./quick-site-themes";
import type { QuickFeaturePlacement } from "./quick-themes/types";

export type { AlinaPlanPartId };

export { DRAFT_ONLY_SECTION_HINT } from "./mail-sketch";

/** The draft's fixed kinds of section and the part of Alina's plan each one is. */
export const DRAFT_KIND_PART = {
  hero: "start",
  steps: "arbetssatt",
  about: "om-oss",
  contact: "kontakt",
} as const satisfies Record<Exclude<QuickDraftSection["kind"], "offer" | "feature">, AlinaPlanPartId>;

/** The draft's offer section, per theme: the part that lists what the company offers. */
export const DRAFT_OFFER_PART: Readonly<Record<QuickThemeId, AlinaPlanPartId>> = {
  bygg: "tjanster",
  fastighet: "tjanster",
  handel: "sortiment",
  industri: "tjanster",
  it: "tjanster",
  kreativ: "tjanster",
  mat: "utbud",
  natur: "tjanster",
  original: "tjanster",
  radgivning: "tjanster",
  service: "tjanster",
  transport: "tjanster",
  utbildning: "tjanster",
  vard: "tjanster",
};

/**
 * Subtypes («theme/variant») whose plan names the offer otherwise: a maker, a
 * hire firm and a car dealer list what they have, not services, and their plans
 * have no «Tjänster» (`alina-plan.ts`).
 */
export const DRAFT_OFFER_PART_BY_VARIANT: Readonly<Record<string, AlinaPlanPartId>> = {
  "industri/produkt": "sortiment",
  "industri/uthyrning": "sortiment",
  "transport/bilhandel": "sortiment",
};

/** The photo templates' offer section (`quick-site.ts`), with the theme their plan follows (`alina-plan.ts`). */
export const PHOTO_OFFER_PART: Readonly<Record<string, AlinaPlanPartId>> = {
  cafe: "utbud",
  barber: "tjanster",
  wilderness: "tjanster",
};

/**
 * The theme's own sections (`slots.features`), per theme and feature id: the
 * part the section is, or `null` for a section of the draft's own that no part
 * covers (it then always stands). A feature missing here also always stands;
 * the test requires every feature of every theme and subtype to be listed.
 */
export const DRAFT_FEATURE_PART: Readonly<Record<QuickThemeId, Readonly<Record<string, AlinaPlanPartId | null>>>> = {
  bygg: { offert: "offert" },
  fastighet: { objekt: "lediga", hyresgaster: "faq" },
  handel: { handla: null },
  industri: { specifikation: null, omraden: null },
  it: { teknik: null },
  kreativ: { arbeten: "projekt" },
  mat: { besok: "hitta", evenemang: null },
  natur: { "hitta-hit": "hitta" },
  original: {},
  // «Bra att ha tänkt på.» is a checklist before the first meeting, not the booking.
  radgivning: { uppdrag: null, "forsta-samtalet": null },
  service: { upplagg: null },
  transport: { forfragan: "bokning" },
  utbildning: { "tva-vagar": "kunder", "for-vem": "kunder", forfragan: null },
  vard: { "for-vem": "kunder", besok: "hitta" },
};

/**
 * Subtypes («theme/variant») whose section of the same id shows something else
 * than the theme's: they override the theme's row, the rest of it stands.
 */
export const DRAFT_FEATURE_PART_BY_VARIANT: Readonly<Record<string, Readonly<Record<string, AlinaPlanPartId | null>>>> = {
  // «Så beställer ni.»: what to tell when ordering (occasion, guests, delivery), the quote request's checklist.
  "mat/catering": { besok: "offert" },
  // «Berätta vad ni söker.»: an interest form for a car, not a test-drive booking.
  "transport/bilhandel": { forfragan: null },
  // «Vi vänder oss till.» beside «För arbetsgivare och kandidater.», which is the plan's «kunder».
  "utbildning/bemanning": { "for-vem": null },
};

const KIND_ZONE: Readonly<Record<Exclude<QuickDraftSection["kind"], "feature">, Zone>> = {
  hero: 0,
  offer: 1,
  steps: 2,
  about: 3,
  contact: 4,
};

const PLACEMENT_ZONE: Readonly<Record<QuickFeaturePlacement, Zone>> = {
  "after-offer": 1,
  "after-steps": 2,
  "after-about": 3,
};

function isThemed(site: QuickSite): site is ThemedQuickSite {
  return typeof (site as Partial<ThemedQuickSite>).category === "string";
}

/**
 * The draft's sections with the part each one is, in the page's order. A part
 * is one section: should two sections ever map to the same part, the first is
 * the part and the later one stands as the draft's own section.
 */
export function draftSectionRefs(site: QuickSite): DraftSectionRef[] {
  if (!isThemed(site)) {
    // A photo template: the hero and the offer beside its second photograph, then a footer.
    const offer = PHOTO_OFFER_PART[String(site.template)] ?? null;
    const offerHeading = photoOfferHeading(String(site.template));
    return [
      { kind: "hero", heading: site.heading.replace(/\s*\n+\s*/g, " "), zone: 0, part: "start" },
      { kind: "offer", ...(offerHeading && { heading: offerHeading }), zone: 1, part: offer },
    ];
  }
  const key = site.variant ? `${site.template}/${site.variant}` : "";
  const features = { ...DRAFT_FEATURE_PART[site.template], ...(key ? DRAFT_FEATURE_PART_BY_VARIANT[key] : undefined) };
  const offer = (key && DRAFT_OFFER_PART_BY_VARIANT[key]) || DRAFT_OFFER_PART[site.template];
  const seen = new Set<AlinaPlanPartId>();
  return quickDraftSections(site).map((section) => {
    const mapped = section.kind === "feature"
      ? (Object.hasOwn(features, section.feature?.id ?? "") ? features[section.feature!.id] : null)
      : section.kind === "offer" ? offer : DRAFT_KIND_PART[section.kind];
    const part = mapped && !seen.has(mapped) ? mapped : null;
    if (part) seen.add(part);
    const zone = section.kind !== "feature" ? KIND_ZONE[section.kind]
      : section.feature ? PLACEMENT_ZONE[section.feature.placement] : 2;
    return { kind: section.kind, heading: section.heading, zone, part };
  });
}

/** The parts of Alina's plan the draft has a section for, in the draft's order. */
export function draftPlanParts(site: QuickSite): AlinaPlanPartId[] {
  return draftSectionRefs(site).flatMap((section) => (section.part ? [section.part] : []));
}

/**
 * The site Alina's plan is built from for this draft: its theme, its subtype
 * and the parts its sketch shows, which the cube then preselects. Server-side:
 * the page hands the sections to the cube (`AlinaStart.planSections`).
 */
export function alinaPlanSiteFor(site: QuickSite): AlinaPlanSite {
  const variant = isThemed(site) ? site.variant : undefined;
  return { template: String(site.template), ...(variant && { variant }), draftParts: draftPlanParts(site) };
}

/**
 * The start page's sections for the campaign's first build. `chosen` is the
 * stored choice (`CampaignFirstBuildInput.sections`); a choice the plan no
 * longer accepts counts as no choice (`alinaPlanBuildHints`). Without a choice
 * nothing is taken out, and the plan's locked parts (the start page and
 * contact) stand as they do in every choice (`normalizeAlinaPlan`): a photo
 * draft, which has no contact section, gets contact as a part (dokument 05 §3C,
 * 2026-12-12: the change must not drop important sections).
 */
export function startPageFloor(
  site: QuickSite,
  answers: ReadonlyArray<AlinaPlanAnswer>,
  chosen: ReadonlyArray<string>,
  edits?: SketchEdits,
): StartPageFloor {
  // The plan as the cube showed it: a part the draft has is preselected, so unticking it takes it out.
  return applyMailEdits(orderMailSections(draftSectionRefs(site), alinaPlanSiteFor(site), answers, chosen), edits);
}

export function projectMailSketch(
  site: QuickSite, floor: StartPageFloor, name: string, look?: DraftLookId, style?: import("./alina-style").AlinaStyleId,
) {
  const option = isThemed(site) ? draftLookOptions(QUICK_THEMES[site.template].palettes)[look ?? site.look] : undefined;
  return mailSketch(floor, name, option, style ? undefined : site.template);
}
