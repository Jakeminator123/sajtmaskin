/**
 * Alinas byggplan på förslagssidan (ägarbeslut 2026-12-08): när frågorna är
 * klara föreslår hon vilka delar sajten ska få, förvalda efter branschtema och
 * svar, och kunden kan ta bort eller lägga till innan bygget startar.
 *
 * Planen är fast per branschtema, som frågorna (D2): inget modellanrop och
 * ingen kostnad på förslagssidan. Servern bygger samma plan igen när valen
 * kommer och litar bara på sina egna id:n (`normalizeAlinaPlan`). Valen når
 * kundens första meddelande som en rad med etiketter och bygget som
 * instruktioner per del (`alinaPlanBuildHints`).
 *
 * Klientsäker: den enda importen är sidtaket, en konstant utan egna importer.
 * Planen behöver bara temats id, så panelen får den utan att hela utkastet
 * följer med till webbläsaren.
 *
 * Delarna blir egna sidor eller avsnitt på startsidan. Första bygget gör så
 * många sidor som första byggets standard (`DEFAULT_FIRST_BUILD_PAGE_COUNT`,
 * ägarbeslut 2026-12-10: en sida), startsidan inräknad. Har kunden valt fler
 * delar än så säger planen det (`alinaPlanLine`) och bygget lägger resten på
 * startsidan (`campaign-first-build.ts`), så ingen del försvinner. Resten sparas
 * som förslag på egna sidor.
 */
import { DEFAULT_FIRST_BUILD_PAGE_COUNT } from "@/lib/gen/route-plan/page-ceiling";

/**
 * The draft's template id and, for a theme with subtypes, its variant
 * (`ThemedQuickSite.variant`). `draftParts`: the parts the sketch has a section
 * for (`draft-floor.ts`); the plan preselects them, so the cube shows what the
 * build makes. Which parts are chosen never depends on it, only the defaults.
 */
export type AlinaPlanSite = { template: string; variant?: string; draftParts?: ReadonlyArray<string> };

export type AlinaPlanSection = {
  id: string;
  /** Det kunden ser på valet. */
  label: string;
  /** Förvald. Kunden kan ändra alla utom de låsta. */
  selected: boolean;
  /** Startsidan och kontakten finns alltid med. */
  locked?: true;
};

type CatalogEntry = {
  label: string;
  /** Instruction for the generation. Never shown to the customer. */
  hint: string;
};

const NO_INVENTION = "Never invent company-specific facts; where the company must fill something in, show a clearly marked placeholder.";

/**
 * Each part's instruction says what the section is built of (ägarbeslut
 * 2026-12-10, SKISSGOLV; dokument 05 §3C): a component with real structure,
 * never one or two sentences. The first build's size follows the chosen parts,
 * not a count; the depth comes from structure and function, and each part's
 * rule against invented facts stands as before.
 */
const CATALOG = {
  start: {
    label: "Startsida",
    hint: "A hero that says in one glance what the company does, and where when the place is known, with the primary call to action and a quieter second action. Below it, a row of only the short facts the context gives (trade, place, registration year): fewer when fewer are known, none when none are, never a filler fact.",
  },
  tjanster: {
    label: "Tjänster",
    hint: `A services section with one card per registered activity (each offer the draft shows). Each card has a title, two or three sentences and a list of what such a job usually includes that opens on a click, marked as an example the company adjusts. ${NO_INVENTION}`,
  },
  utbud: {
    label: "Meny och utbud",
    hint: "A menu or offer section grouped into categories the visitor switches between (tabs or a filter), with clearly marked placeholders for items and prices. Never invent dishes, products or prices.",
  },
  sortiment: {
    label: "Sortiment",
    hint: "A product range section grouped by category, with a filter or tabs between the categories and clearly marked placeholders for products and photos. Never invent products, brands or prices.",
  },
  lediga: {
    label: "Ledigt just nu",
    hint: "A listing section for available premises or homes, with clearly marked placeholder cards (type, size and access as fields the company fills in), a filter by type and a way to ask about an object. Never invent objects, sizes or rents.",
  },
  projekt: {
    label: "Tidigare jobb",
    hint: "A reference gallery with clearly marked placeholders where the company adds its own photos and short descriptions, in a grid with a filter by kind of job and a larger view on click. Never invent projects, customers or results.",
  },
  kunder: {
    label: "Kunder och uppdrag",
    hint: "A section about who the company helps and typical assignments, written in general terms, as tabs or cards per kind of customer with what they usually need. Never invent customer names, logos or quotes.",
  },
  arbetssatt: {
    label: "Så arbetar vi",
    hint: "A process section in four or five numbered steps, from first contact to finished delivery, shown as a timeline or stepper where each step says what happens and what the customer does. No promised times.",
  },
  offert: {
    label: "Offertförfrågan",
    hint: "A quote request form: what the job is (a choice of kind of job), where, when, a free-text description and the visitor's contact details, with validation and a clear confirmation, next to a checklist of what is good to have ready. In the design stage the form is a demo and must say so discreetly.",
  },
  bokning: {
    label: "Bokning",
    hint: "A booking request section with a clear call to action and a short form with choices (what, preferred day, time of day), validation and a confirmation. In the design stage it is a demo. Never invent times, prices or availability.",
  },
  omrade: {
    label: "Var vi arbetar",
    hint: "A service area section built on the registered place, with the area shown as a list or a simple drawn map. Other towns are placeholders for the company to fill in, never stated as facts.",
  },
  hitta: {
    label: "Hitta hit och öppettider",
    hint: "A find-us section with clearly marked placeholders for address, map and opening hours, and practical points (parking, accessibility, how to get there) as placeholders. Never invent an address or opening hours.",
  },
  "om-oss": {
    label: "Om oss",
    hint: `An about section built on the registered facts (industry, place, registration year): a short text, a fact box with those facts, and placeholders for people and photos. ${NO_INVENTION}`,
  },
  faq: {
    label: "Vanliga frågor",
    hint: "An FAQ with five to seven questions typical for the industry, in an accordion. Answers stay general and are marked for the company to adjust; no invented prices, times or guarantees.",
  },
  kontakt: {
    label: "Kontakt",
    hint: "A contact section with clearly marked placeholders for phone, e-mail and address, and a contact form with a choice of subject, validation and a confirmation (a demo in the design stage).",
  },
} as const satisfies Record<string, CatalogEntry>;

type SectionId = keyof typeof CATALOG;

/** A part of Alina's plan: the server's own ids. */
export type AlinaPlanPartId = SectionId;

/** The generation's instruction for a part, also where the plan of this theme lacks it (`draft-floor.ts`). */
export function alinaPlanPartHint(id: AlinaPlanPartId): string {
  return CATALOG[id].hint;
}

/**
 * What each part holds, in the customer's words: the description of a page
 * suggestion for a part the first build made a start page section of.
 */
const PAGE_ABOUT: Record<SectionId, string> = {
  start: "Vad företaget gör och var, med den viktigaste knappen.",
  tjanster: "Tjänsterna, ett kort per verksamhet, med vad som brukar ingå.",
  utbud: "Meny och utbud, med platser för rätter, varor och priser som ni fyller i.",
  sortiment: "Sortimentet per kategori, med platser för produkter och bilder.",
  lediga: "Lediga lokaler eller bostäder, som kort som ni fyller i.",
  projekt: "Tidigare jobb, med plats för era egna bilder och korta beskrivningar.",
  kunder: "Vilka ni hjälper och typiska uppdrag.",
  arbetssatt: "Så arbetar ni, steg för steg från första kontakt till färdigt jobb.",
  offert: "Ett formulär för offertförfrågan: vad jobbet gäller, var, när och kontaktuppgifter.",
  bokning: "Bokning, med en tydlig knapp och ett kort formulär.",
  omrade: "Orterna ni arbetar på, med den registrerade orten som utgångspunkt.",
  hitta: "Adress, karta och öppettider.",
  "om-oss": "Om företaget: bransch, ort och historia, med plats för personer och bilder.",
  faq: "Vanliga frågor för branschen, med svar som ni justerar.",
  kontakt: "Telefon, e-post, adress och ett enkelt kontaktformulär.",
};
/** A section, optionally with the theme's own label; `true` means preselected. */
type ThemeRow = readonly [SectionId, boolean, string?];

const GENERIC: ReadonlyArray<ThemeRow> = [
  ["tjanster", true, "Det vi erbjuder"],
  ["om-oss", true],
  ["offert", false],
  ["faq", false],
];

const THEMES: Record<string, ReadonlyArray<ThemeRow>> = {
  bygg: [["tjanster", true], ["projekt", true], ["offert", true], ["om-oss", true], ["omrade", false], ["faq", false]],
  fastighet: [["tjanster", true, "Fastigheter och förvaltning"], ["lediga", true], ["om-oss", true], ["faq", false]],
  handel: [["sortiment", true], ["hitta", true], ["om-oss", true], ["faq", false]],
  industri: [["tjanster", true, "Vad vi tillverkar och levererar"], ["offert", true], ["om-oss", true], ["kunder", false, "Branscher vi arbetar med"], ["faq", false]],
  it: [["tjanster", true], ["kunder", true], ["arbetssatt", true], ["om-oss", true], ["bokning", false, "Boka ett möte"], ["faq", false]],
  kreativ: [["projekt", true, "Arbeten vi har gjort"], ["tjanster", true], ["om-oss", true], ["bokning", false, "Boka ett möte"], ["faq", false]],
  mat: [["utbud", true], ["hitta", true], ["bokning", true], ["om-oss", false], ["faq", false]],
  natur: [["tjanster", true, "Aktiviteter och utbud"], ["bokning", true], ["hitta", true, "Platsen och hitta hit"], ["om-oss", false], ["faq", false]],
  radgivning: [["tjanster", true], ["kunder", true, "Vilka vi hjälper"], ["bokning", true, "Boka ett första samtal"], ["om-oss", true], ["faq", false]],
  service: [["tjanster", true], ["bokning", true], ["omrade", true], ["om-oss", false], ["offert", false], ["faq", false]],
  transport: [["tjanster", true], ["bokning", true, "Boka tid eller transport"], ["omrade", true], ["om-oss", false], ["offert", false], ["faq", false]],
  utbildning: [["tjanster", true, "Kurser och utbud"], ["bokning", true, "Anmälan"], ["om-oss", true], ["faq", false]],
  vard: [["tjanster", true, "Behandlingar och tjänster"], ["bokning", true], ["hitta", true], ["om-oss", false], ["faq", false]],

  // Temanas undertyper («tema/variant») där temats egen plan inte passar:
  // ett bemanningsföretag har inga kurser och en biluthyrare tillverkar inget.
  "fastighet/formedling": [["lediga", true, "Till salu"], ["tjanster", true, "Så arbetar vi med en försäljning"], ["bokning", true, "Boka ett möte"], ["om-oss", true], ["faq", false]],
  "handel/e-handel": [["sortiment", true], ["faq", true, "Frakt, betalning och frågor"], ["om-oss", true]],
  "industri/energi": [["tjanster", true], ["projekt", true, "Installationer vi har gjort"], ["offert", true], ["om-oss", true], ["faq", false]],
  "industri/produkt": [["sortiment", true, "Produkter"], ["om-oss", true], ["offert", false, "Förfrågan"], ["faq", false]],
  "industri/uthyrning": [["sortiment", true, "Det vi hyr ut"], ["offert", true, "Prisförfrågan"], ["hitta", true], ["om-oss", false], ["faq", false]],
  "it/spel": [["projekt", true, "Spel och produktioner"], ["om-oss", true], ["tjanster", false], ["faq", false]],
  "kreativ/musik": [["projekt", true, "Produktioner"], ["tjanster", true], ["om-oss", true], ["bokning", false, "Boka ett möte"], ["faq", false]],
  "mat/catering": [["utbud", true, "Menyer och upplägg"], ["offert", true], ["om-oss", true], ["faq", false]],
  "mat/upplevelse": [["utbud", true, "Boende och upplevelser"], ["bokning", true], ["hitta", true, "Hitta hit"], ["om-oss", false], ["faq", false]],
  "natur/djuromsorg": [["tjanster", true], ["bokning", true, "Boka plats"], ["hitta", true], ["om-oss", false], ["faq", false]],
  "natur/klinik": [["tjanster", true, "Behandlingar och tjänster"], ["bokning", true, "Boka en tid"], ["hitta", true], ["om-oss", false], ["faq", false]],
  "natur/konsult": [["tjanster", true], ["kunder", true, "Vilka vi hjälper"], ["om-oss", true], ["faq", false]],
  "natur/marin": [["tjanster", true], ["offert", true], ["hitta", true, "Hitta hit"], ["om-oss", false], ["faq", false]],
  "service/bevakning": [["tjanster", true], ["offert", true], ["omrade", true], ["om-oss", false], ["faq", false]],
  "transport/bilhandel": [["sortiment", true, "Bilar i lager"], ["hitta", true], ["om-oss", true], ["bokning", false, "Boka en provkörning"], ["faq", false]],
  "transport/taxi": [["tjanster", true], ["bokning", true, "Boka en resa"], ["omrade", true, "Var vi kör"], ["om-oss", false], ["faq", false]],
  "transport/verkstad": [["tjanster", true], ["bokning", true, "Boka en tid"], ["hitta", true], ["om-oss", false], ["faq", false]],
  "utbildning/bemanning": [["tjanster", true], ["kunder", true, "För arbetsgivare och kandidater"], ["bokning", true, "Boka ett möte"], ["om-oss", true], ["faq", false]],
  "utbildning/coach": [["tjanster", true, "Coaching och upplägg"], ["bokning", true, "Boka ett första samtal"], ["om-oss", true], ["faq", false]],
  "vard/kurs": [["tjanster", true, "Kurser och utbud"], ["bokning", true, "Anmälan"], ["hitta", true], ["om-oss", false], ["faq", false]],
  "vard/omsorg": [["tjanster", true], ["kunder", true, "Vilka vi hjälper"], ["om-oss", true], ["faq", false]],
};

/** Every key with a plan of its own: a theme id, or «theme/variant». The test holds them to the theme registry. */
export const ALINA_PLAN_KEYS: readonly string[] = Object.keys(THEMES);

/** Fotomallarna hör till ett av branschtemana, som i `alina-questions.ts`. */
const PHOTO_THEME: Record<string, string> = { cafe: "mat", barber: "vard", wilderness: "natur" };

/** The section a quick choice on the question «Vad ska besökarna helst göra» asks for. */
const ACTION_SECTION: Record<string, SectionId> = {
  boka: "bokning",
  offert: "offert",
  hitta: "hitta",
  handla: "sortiment",
};

export type AlinaPlanAnswer = { questionId: string; choiceId?: string };

function rowsFor(site: AlinaPlanSite): ReadonlyArray<ThemeRow> {
  const template = String(site.template);
  const key = PHOTO_THEME[template] ?? template;
  const variant = typeof site.variant === "string" && site.variant ? `${key}/${site.variant}` : "";
  if (variant && Object.hasOwn(THEMES, variant)) return THEMES[variant];
  return Object.hasOwn(THEMES, key) ? THEMES[key] : GENERIC;
}

/**
 * The plan Alina proposes: the start page, the theme's sections and the
 * contact section. A section the sketch shows is preselected. The visitor's
 * answer about what visitors should do turns its section on, and adds it when
 * the theme does not have it.
 */
export function buildAlinaPlan(site: AlinaPlanSite, answers: ReadonlyArray<AlinaPlanAnswer> = []): AlinaPlanSection[] {
  const shown = new Set(Array.isArray(site.draftParts) ? site.draftParts : []);
  const rows: Array<[SectionId, boolean, string?]> = rowsFor(site)
    .map(([id, selected, label]) => [id, selected || shown.has(id), label]);
  const action = answers.find((answer) => answer.questionId === "action")?.choiceId;
  const wanted = action && Object.hasOwn(ACTION_SECTION, action) ? ACTION_SECTION[action] : undefined;
  if (wanted) {
    const existing = rows.find(([id]) => id === wanted);
    if (existing) existing[1] = true;
    else rows.splice(Math.min(rows.length, 2), 0, [wanted, true]);
  }
  return [
    { id: "start", label: CATALOG.start.label, selected: true, locked: true },
    ...rows.map(([id, selected, label]) => ({ id, label: label ?? CATALOG[id].label, selected })),
    { id: "kontakt", label: CATALOG.kontakt.label, selected: true, locked: true },
  ];
}

/** The ids Alina preselects, in the plan's order. */
export function alinaPlanDefaults(site: AlinaPlanSite, answers: ReadonlyArray<AlinaPlanAnswer> = []): string[] {
  return buildAlinaPlan(site, answers).filter((section) => section.selected).map((section) => section.id);
}

/**
 * The visitor's choice as the server accepts it: known ids only, in the plan's
 * order, with the locked sections always in. `null` when the input is not a
 * list of the plan's ids, so a forged or stale choice never reaches the build.
 */
export function normalizeAlinaPlan(
  site: AlinaPlanSite,
  answers: ReadonlyArray<AlinaPlanAnswer>,
  chosen: unknown,
): string[] | null {
  if (!Array.isArray(chosen) || chosen.length > 20) return null;
  const plan = buildAlinaPlan(site, answers);
  const known = new Set(plan.map((section) => section.id));
  if (chosen.some((id) => typeof id !== "string" || !known.has(id))) return null;
  const picked = new Set(chosen as string[]);
  return plan.filter((section) => section.locked || picked.has(section.id)).map((section) => section.id);
}

/**
 * The chosen sections with the label the visitor saw and the generation's
 * instruction. Empty when a stored choice names a section the plan no longer
 * has: a choice made before the plan changed is dropped whole, as a forged one
 * is, so the build never gets a plan the visitor did not see.
 */
export function alinaPlanBuildHints(
  site: AlinaPlanSite,
  answers: ReadonlyArray<AlinaPlanAnswer>,
  ids: ReadonlyArray<string>,
): Array<{ id: string; label: string; hint: string }> {
  const picked = new Set(ids);
  const plan = buildAlinaPlan(site, answers);
  if (ids.some((id) => !plan.some((section) => section.id === id))) return [];
  return plan
    .filter((section) => picked.has(section.id))
    .map((section) => ({ id: section.id, label: section.label, hint: CATALOG[section.id as SectionId].hint }));
}

/**
 * The chosen parts except the start page, as the first build's page
 * suggestions (ägarbeslut 2026-12-10): the route plan saves them, so what the
 * plan promises («Övriga delar … sparas som förslag på egna sidor») holds for
 * every part. Name and description are Swedish, for the customer and Alina;
 * the anchor is the part's id, the start page section's id.
 */
export function alinaPlanPageTopics(
  site: AlinaPlanSite,
  answers: ReadonlyArray<AlinaPlanAnswer>,
  ids: ReadonlyArray<string>,
): Array<{ path: string; name: string; summary: string; anchor: string }> {
  return alinaPlanBuildHints(site, answers, ids)
    .filter((section) => section.id !== "start")
    .map((section) => ({
      path: `/${section.id}`,
      name: section.label,
      summary: `${PAGE_ABOUT[section.id as SectionId]} Byggs som ett följdbygge: avsnittet på startsidan blir en egen sida och menyn länkar dit.`,
      anchor: section.id,
    }));
}

/** The parts whose deselection is a building block's: the engine must not install it. */
const PART_CAPABILITY: Partial<Record<SectionId, string>> = { bokning: "booking" };

/**
 * The capabilities of the parts the cube preselected and the visitor unticked
 * (dokument 05 B4, F17): the build excludes their block, whatever the message's
 * words say (`campaign-first-build-phase.ts`). A part that was never
 * preselected and stayed so is no deselection: an explicit order in the
 * visitor's own words can still choose its block. `site` must be the plan as
 * the cube showed it (`alinaPlanSiteFor`), so the sketch's parts count as
 * preselected. Empty without a choice, and for a stored choice the plan no
 * longer matches, as `alinaPlanBuildHints`.
 */
export function alinaPlanUntickedCapabilities(
  site: AlinaPlanSite,
  answers: ReadonlyArray<AlinaPlanAnswer>,
  ids: ReadonlyArray<string>,
): string[] {
  return untickedSections(site, answers, ids).flatMap((section) => PART_CAPABILITY[section.id as SectionId] ?? []);
}

/**
 * The parts the cube preselected and the visitor unticked, by the label the
 * visitor saw, in the plan's order: the explicit deselections the mail's
 * first message names (pilot 1 fynd 1, 2026-12-14). Same rule and same `site`
 * as `alinaPlanUntickedCapabilities`: a part never preselected is no
 * deselection, and a stored choice the plan no longer matches gives none.
 */
export function alinaPlanUntickedLabels(
  site: AlinaPlanSite,
  answers: ReadonlyArray<AlinaPlanAnswer>,
  ids: ReadonlyArray<string>,
): string[] {
  return untickedSections(site, answers, ids).map((section) => section.label);
}

function untickedSections(
  site: AlinaPlanSite,
  answers: ReadonlyArray<AlinaPlanAnswer>,
  ids: ReadonlyArray<string>,
): AlinaPlanSection[] {
  if (ids.length === 0) return [];
  const plan = buildAlinaPlan(site, answers);
  if (ids.some((id) => !plan.some((section) => section.id === id))) return [];
  const picked = new Set(ids);
  return plan.filter((section) => section.selected && !section.locked && !picked.has(section.id));
}

/** «Bokning, Om oss och Kontakt». */
export function joinPlanLabels(labels: ReadonlyArray<string>): string {
  return labels.length > 1 ? `${labels.slice(0, -1).join(", ")} och ${labels.at(-1)}` : (labels[0] ?? "");
}

/** «Startsida, Tjänster, Tidigare jobb och Kontakt». */
export function alinaPlanLabels(site: AlinaPlanSite, answers: ReadonlyArray<AlinaPlanAnswer>, ids: ReadonlyArray<string>): string {
  return joinPlanLabels(alinaPlanBuildHints(site, answers, ids).map((section) => section.label));
}

/** How many of the parts the first build makes into pages, the start page included: the route plan's first-build default. */
export const ALINA_PLAN_PAGE_LIMIT = DEFAULT_FIRST_BUILD_PAGE_COUNT;

const NUMBER_WORDS: Record<number, string> = { 2: "två", 3: "tre", 4: "fyra", 5: "fem", 6: "sex", 7: "sju", 8: "åtta" };
const PAGE_LIMIT_WORD = NUMBER_WORDS[ALINA_PLAN_PAGE_LIMIT] ?? String(ALINA_PLAN_PAGE_LIMIT);

/**
 * The plan's promise about pages: a line only when the visitor has chosen more
 * parts than the first build can make into pages. The number is the ceiling's
 * own, so the line follows the ceiling if the owner changes it. The card has no
 * tick for one page: one page is the default (ägarbeslut 2026-12-10), and the
 * server still takes `start.onePage` from older clients.
 */
export function alinaPlanPagesLine(chosenCount: number): string {
  if (chosenCount <= ALINA_PLAN_PAGE_LIMIT) return "";
  if (ALINA_PLAN_PAGE_LIMIT === 1) {
    return "Första bygget gör startsidan. Övriga delar blir avsnitt på den och sparas som förslag på egna sidor, som ni kan bygga efteråt.";
  }
  return `Första bygget gör högst ${PAGE_LIMIT_WORD} av delarna till egna sidor, startsidan inräknad. Resten blir avsnitt på startsidan, och ni kan göra dem till egna sidor efteråt.`;
}

/**
 * Alina's line above the plan. It says why a section is in when the visitor's
 * own answer put it there, and stops saying so once the visitor has taken the
 * section out (`chosen`: the ids now selected). It ends with what the first
 * build does with more parts than it can make into pages. Shown in the panel, never said
 * aloud.
 */
export function alinaPlanLine(
  site: AlinaPlanSite,
  answers: ReadonlyArray<AlinaPlanAnswer>,
  chosen?: ReadonlyArray<string>,
): string {
  const plan = buildAlinaPlan(site, answers);
  const action = answers.find((answer) => answer.questionId === "action")?.choiceId;
  const wanted = action && Object.hasOwn(ACTION_SECTION, action) ? ACTION_SECTION[action] : undefined;
  const section = wanted && (!chosen || chosen.includes(wanted))
    ? plan.find((item) => item.id === wanted)
    : undefined;
  const picked = plan.filter((item) => item.locked || (chosen ? chosen.includes(item.id) : item.selected));
  const lines = [
    "Så här tänker jag lägga upp sajten. Tryck på en del för att ta bort eller lägga till den.",
    section ? `«${section.label}» är med eftersom ni vill att besökarna ska kunna det.` : "",
    alinaPlanPagesLine(picked.length),
  ];
  return lines.filter(Boolean).join(" ");
}

/** What the first build is, in the words the visitor meets before pressing the button. */
export const ALINA_CLEAN_START_LINE =
  "Första versionen är en ren startpunkt: tydlig, korrekt och klar att bygga vidare på. Sedan säger ni vad som ska ändras, läggas till eller tas bort.";
