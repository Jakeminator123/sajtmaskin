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
import {
  alinaPlanBuildHints,
  alinaPlanPartHint,
  buildAlinaPlan,
  type AlinaPlanAnswer,
  type AlinaPlanPartId,
  type AlinaPlanSite,
} from "./alina-plan";
import { photoOfferHeading, type QuickSite } from "./quick-site";
import { quickDraftSections, type QuickDraftSection, type ThemedQuickSite } from "./quick-site-themed";
import type { QuickThemeId } from "./quick-site-themes";
import type { QuickFeaturePlacement } from "./quick-themes/types";

export type { AlinaPlanPartId };

/** Where on the page a section belongs: the draft's own order, from the hero (0) to the contact section (4). */
type Zone = 0 | 1 | 2 | 3 | 4;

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

type DraftSectionRef = { kind: QuickDraftSection["kind"]; heading?: string; zone: Zone; part: AlinaPlanPartId | null };

function isThemed(site: QuickSite): site is ThemedQuickSite {
  return typeof (site as Partial<ThemedQuickSite>).category === "string";
}

/**
 * The draft's sections with the part each one is, in the page's order. A part
 * is one section: should two sections ever map to the same part, the first is
 * the part and the later one stands as the draft's own section.
 */
function draftSectionRefs(site: QuickSite): DraftSectionRef[] {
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
 * the page hands the parts to the cube (`AlinaStart.planDraftParts`).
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
): StartPageFloor {
  // The plan as the cube showed it: a part the draft has is preselected, so unticking it takes it out.
  const planSite = alinaPlanSiteFor(site);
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

  const draft = draftSectionRefs(site);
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
