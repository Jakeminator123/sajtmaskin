import { withoutContacts } from "./contact-details";
import type { QuickSite } from "./quick-site";
import type { ThemedQuickSite } from "./quick-site-themed";

/**
 * Alinas frågor på förslagssidan i direktlänksflödet (beslut D2,
 * 2026-12-07): fasta per branschtema, högst tre, utan modellanrop och utan
 * kostnad. Frågorna byggs ur det sparade förslaget, så den första frågan kan
 * erbjuda företagets egna registrerade verksamheter som snabbval.
 *
 * Modulen är klientsäker: den importerar bara typer från förslagsmodulerna (och
 * den importfria `contact-details.ts`), så bilddata och renderare aldrig följer
 * med till webbläsaren. Servern bygger
 * samma frågor igen när svaren kommer (`alina-start-prompt.ts`) och litar bara
 * på sina egna id:n och etiketter.
 */

export const ALINA_FREE_TEXT_MAX = 200;
export const ALINA_MAX_QUESTIONS = 3;

export type AlinaQuestionId = "focus" | "action" | "edge";
export type AlinaChoice = { id: string; label: string };
export type AlinaQuestion = {
  id: AlinaQuestionId;
  /** Plats i listan, räknat från 1. */
  position: 1 | 2 | 3;
  /** Alinas fråga. Lugn svenska, inga utropstecken. */
  prompt: string;
  /** 2–6 snabbval. */
  choices: AlinaChoice[];
  /**
   * The choice Alina suggests, marked «Alinas förslag» on the cube. Only where
   * the order is the theme's own (the action the industry's visitors most often
   * want); never a guess about the company.
   */
  suggestedChoiceId?: string;
  freeTextLabel: string;
  freeTextPlaceholder: string;
  /** Rubriken som svaret står under i byggprompten. */
  promptLabel: string;
};
export type AlinaIntro = {
  companyName: string;
  categoryLabel: string | null;
  place: string | null;
  /** 1–2 meningar: hälsning med namnet och vad hon vet ur registret. */
  lines: string[];
  /**
   * What Alina knows from the register, as the draft shows it: industry, place,
   * registration year and the registered activities. Shown under the greeting,
   * never said aloud. Never org number, address or contact details.
   */
  facts: Array<{ label: string; value: string }>;
};
export type AlinaStart = {
  intro: AlinaIntro;
  questions: AlinaQuestion[];
  /** The draft's template id: what Alina's plan (`alina-plan.ts`) is chosen from. */
  planTheme: string;
  /** The theme's subtype, when the draft has one. */
  planVariant?: string;
  /**
   * The parts the sketch has a section for: the cube preselects them, so it
   * shows what the build makes. Set by the server page (`draft-floor.ts`
   * `draftPlanParts`), which keeps the theme registry off the client.
   */
  planPhotos?: ReturnType<typeof import("./quick-site").quickSketchPhotos>;
  planSections?: import("./mail-sketch").DraftSectionRef[];
  /**
   * Alina's personal wording on the campaign mail's page (H30 PR B), only
   * when `ALINA_AVATAR_AUDIENCE` includes `campaign`: the contact's first name
   * in the greeting when there is one, and «Först har jag bara …».
   */
  personal?: true;
};
export type AlinaStartOptions = { personal: true; contactFirstName?: string };

type ActionId = "ring" | "boka" | "offert" | "hitta" | "handla" | "fraga";
type Bank = {
  /** Fylls på när företaget har färre än två egna verksamheter. */
  focus: ReadonlyArray<readonly [string, string]>;
  /** Handlingarna i temats ordning, med valfri egen etikett. */
  actions: ReadonlyArray<ActionId | readonly [ActionId, string]>;
  edgePrompt: string;
  edge: ReadonlyArray<readonly [string, string]>;
  edgePlaceholder: string;
  /** Fritextexemplen ska passa branschen; den allmänna banken är neutral. */
  focusPlaceholder: string;
  actionPlaceholder: string;
};

const ACTION_LABEL: Record<ActionId, string> = {
  ring: "Ringa oss",
  boka: "Boka en tid",
  offert: "Be om en offert",
  hitta: "Hitta till oss",
  handla: "Handla eller se sortimentet",
  fraga: "Skicka en fråga",
};

const DIFFER = "Vad skiljer er från andra i branschen?";

const GENERIC: Bank = {
  focus: [["tjanster", "Det vi erbjuder"], ["om-oss", "Vilka vi är"], ["kontakt", "Hur man når oss"]],
  actions: ["fraga", "ring", "offert", "hitta"],
  edgePrompt: DIFFER,
  edge: [
    ["personlig-service", "Personlig service"],
    ["erfarenhet", "Lång erfarenhet"],
    ["snabba-svar", "Snabba svar"],
    ["lokalt", "Vi finns nära kunderna"],
  ],
  edgePlaceholder: "Till exempel att ni alltid svarar samma dag",
  focusPlaceholder: "Till exempel det ni oftast får frågor om",
  actionPlaceholder: "Till exempel läsa om hur ni arbetar",
};

const BANKS: Record<string, Bank> = {
  bygg: {
    focus: [["tjanster", "Våra tjänster"], ["tidigare-jobb", "Jobb vi har gjort"], ["omrade", "Var vi arbetar"]],
    actions: ["offert", "ring", "fraga", "hitta"],
    edgePrompt: DIFFER,
    edge: [
      ["hantverk", "Noggrant hantverk"],
      ["haller-tider", "Vi håller tider och budget"],
      ["erfarenhet", "Lång erfarenhet"],
      ["lokalt", "Lokalt och nära"],
    ],
    edgePlaceholder: "Till exempel att ni lämnar garanti på arbetet",
    focusPlaceholder: "Till exempel det ni oftast får uppdrag om",
    actionPlaceholder: "Till exempel boka ett hembesök",
  },
  fastighet: {
    focus: [["lediga-lokaler", "Lediga lokaler och bostäder"], ["fastigheter", "Våra fastigheter"], ["forvaltning", "Hur vi förvaltar"]],
    actions: ["fraga", "ring", ["boka", "Boka en visning"], "hitta"],
    edgePrompt: DIFFER,
    edge: [
      ["langsiktigt", "Vi äger långsiktigt"],
      ["nara-hyresgaster", "Nära kontakt med hyresgästerna"],
      ["skotsel", "Välskötta fastigheter"],
      ["lokalt", "Lokal kännedom"],
    ],
    edgePlaceholder: "Till exempel att ni har egen fastighetsskötare",
    focusPlaceholder: "Till exempel det som är ledigt just nu",
    actionPlaceholder: "Till exempel anmäla intresse för en lokal eller bostad",
  },
  handel: {
    focus: [["sortiment", "Sortimentet"], ["butiken", "Butiken"], ["erbjudanden", "Aktuella erbjudanden"]],
    actions: ["handla", "hitta", "ring", "fraga"],
    edgePrompt: DIFFER,
    edge: [
      ["urval", "Brett urval"],
      ["radgivning", "Kunnig rådgivning"],
      ["priser", "Bra priser"],
      ["lokalt", "Lokal butik med personlig service"],
    ],
    edgePlaceholder: "Till exempel att ni tar hem varor på beställning",
    focusPlaceholder: "Till exempel veckans nyheter i butiken",
    actionPlaceholder: "Till exempel reservera en vara och hämta i butiken",
  },
  industri: {
    focus: [["tjanster", "Vad vi tillverkar och levererar"], ["kapacitet", "Maskiner och kapacitet"], ["branscher", "Branscher vi arbetar med"]],
    actions: ["offert", "fraga", "ring", "hitta"],
    edgePrompt: DIFFER,
    edge: [
      ["precision", "Precision och kvalitet"],
      ["leveranssakerhet", "Leveranssäkerhet"],
      ["flexibilitet", "Flexibla lösningar"],
      ["certifiering", "Certifierade processer"],
    ],
    edgePlaceholder: "Till exempel att ni levererar inom en vecka",
    focusPlaceholder: "Till exempel det ni oftast levererar",
    actionPlaceholder: "Till exempel skicka en förfrågan med underlag",
  },
  it: {
    focus: [["tjanster", "Våra tjänster"], ["kunder", "Kunder och uppdrag"], ["arbetssatt", "Hur vi arbetar"]],
    actions: ["fraga", "offert", ["boka", "Boka ett möte"], "ring"],
    edgePrompt: DIFFER,
    edge: [
      ["specialist", "Djup specialistkunskap"],
      ["personlig-kontakt", "En fast kontaktperson"],
      ["snabba-svar", "Snabba svar"],
      ["enkelt-sprak", "Vi förklarar utan krångliga ord"],
    ],
    edgePlaceholder: "Till exempel att ni har support dygnet runt",
    focusPlaceholder: "Till exempel drift och support för små företag",
    actionPlaceholder: "Till exempel anmäla ett ärende till supporten",
  },
  kreativ: {
    focus: [["arbeten", "Arbeten vi har gjort"], ["tjanster", "Vad vi erbjuder"], ["om-oss", "Vilka vi är"]],
    actions: ["fraga", ["boka", "Boka ett möte"], "offert", "ring"],
    edgePrompt: "Vilken känsla ska sajten ge?",
    edge: [
      ["lekfull", "Lekfull och färgstark"],
      ["stilren", "Stilren och luftig"],
      ["personlig", "Personlig och varm"],
      ["djarv", "Djärv och modig"],
    ],
    edgePlaceholder: "Till exempel mörk och elegant",
    focusPlaceholder: "Till exempel era senaste uppdrag",
    actionPlaceholder: "Till exempel se fler av våra arbeten",
  },
  mat: {
    focus: [["meny", "Vårt utbud"], ["oppettider", "Öppettider och läge"], ["miljon", "Miljön"]],
    actions: [["boka", "Boka"], "hitta", "ring", "fraga"],
    edgePrompt: DIFFER,
    edge: [
      ["hemlagat", "Gjort med omsorg"],
      ["lokala-ravaror", "Lokala råvaror"],
      ["miljon", "Miljön och stämningen"],
      ["personligt", "Personligt bemötande"],
    ],
    edgePlaceholder: "Till exempel att ni använder råvaror från trakten",
    focusPlaceholder: "Till exempel det gästerna oftast kommer för",
    actionPlaceholder: "Till exempel beställa till ett större sällskap",
  },
  natur: {
    focus: [["aktiviteter", "Vad vi erbjuder"], ["platsen", "Platsen"], ["priser-sasong", "Säsong och bokning"]],
    actions: [["boka", "Boka"], "fraga", "hitta", "ring"],
    edgePrompt: DIFFER,
    edge: [
      ["naturen", "Naturen runt omkring"],
      ["erfarenhet", "Lång erfarenhet"],
      ["lugn", "Lugn och avkoppling"],
      ["aventyr", "Personligt bemötande"],
    ],
    edgePlaceholder: "Till exempel något kunderna brukar berömma er för",
    focusPlaceholder: "Till exempel det ni är mest kända för",
    actionPlaceholder: "Till exempel se priser och öppettider",
  },
  radgivning: {
    focus: [["tjanster", "Våra tjänster"], ["vilka-vi-hjalper", "Vilka vi hjälper"], ["om-oss", "Vilka vi är"]],
    actions: [["boka", "Boka ett första samtal"], "fraga", "ring", "offert"],
    edgePrompt: DIFFER,
    edge: [
      ["personlig-kontakt", "Personlig kontakt"],
      ["erfarenhet", "Lång erfarenhet"],
      ["tydliga-priser", "Tydliga priser"],
      ["enkelt-sprak", "Vi förklarar enkelt"],
    ],
    edgePlaceholder: "Till exempel att ni är specialister på små företag",
    focusPlaceholder: "Till exempel det ni oftast anlitas för",
    actionPlaceholder: "Till exempel se vad ett uppdrag kostar",
  },
  service: {
    focus: [["tjanster", "Våra tjänster"], ["omrade", "Var vi arbetar"], ["trygghet", "Hur vi arbetar tryggt"]],
    actions: [["boka", "Boka en tid"], "offert", "ring", "fraga"],
    edgePrompt: DIFFER,
    edge: [
      ["palitlighet", "Pålitlighet"],
      ["snabbt", "Vi kommer snabbt"],
      ["noggrannhet", "Noggrannhet"],
      ["personligt", "Personligt bemötande"],
    ],
    edgePlaceholder: "Till exempel att ni har fasta priser",
    focusPlaceholder: "Till exempel det kunderna oftast bokar",
    actionPlaceholder: "Till exempel se vad tjänsterna kostar",
  },
  transport: {
    focus: [["tjanster", "Våra tjänster"], ["omrade", "Var vi finns"], ["fordon", "Fordon och utrustning"]],
    actions: [["boka", "Boka en tid eller transport"], "ring", "offert", "fraga"],
    edgePrompt: DIFFER,
    edge: [
      ["punktlighet", "Punktlighet"],
      ["dygnet-runt", "Snabb hjälp"],
      ["trygghet", "Kunniga och vana medarbetare"],
      ["lokalt", "Lokal kännedom"],
    ],
    edgePlaceholder: "Till exempel att ni alltid håller utlovad tid",
    focusPlaceholder: "Till exempel det kunderna oftast efterfrågar",
    actionPlaceholder: "Till exempel få ett pris direkt",
  },
  utbildning: {
    focus: [["kurser", "Vad vi erbjuder"], ["om-oss", "Vilka vi är"], ["resultat", "Vad deltagarna får med sig"]],
    actions: [["boka", "Anmäla sig eller boka ett möte"], "fraga", "ring", "offert"],
    edgePrompt: DIFFER,
    edge: [
      ["erfarna-ledare", "Erfarna ledare"],
      ["praktiskt", "Praktiskt och konkret"],
      ["sma-grupper", "Personlig kontakt"],
      ["anpassat", "Upplägg efter behov"],
    ],
    edgePlaceholder: "Till exempel att ni utbildar på plats hos kunden",
    focusPlaceholder: "Till exempel det ni oftast anlitas för",
    actionPlaceholder: "Till exempel anmäla intresse",
  },
  vard: {
    focus: [["behandlingar", "Behandlingar och tjänster"], ["om-oss", "Vilka vi är"], ["mottagningen", "Var vi finns"]],
    actions: [["boka", "Boka en tid"], "ring", "hitta", "fraga"],
    edgePrompt: DIFFER,
    edge: [
      ["omtanke", "Omtanke och tid för varje kund"],
      ["erfarenhet", "Lång erfarenhet"],
      ["lugn-miljo", "En lugn miljö"],
      ["tillganglighet", "Lätt att få en tid"],
    ],
    edgePlaceholder: "Till exempel att ni har kvällstider",
    focusPlaceholder: "Till exempel era vanligaste behandlingar",
    actionPlaceholder: "Till exempel läsa om priser före besöket",
  },
};

/** Fotomallarna hör till ett av branschtemana. */
const PHOTO_THEME: Record<string, string> = { cafe: "mat", barber: "vard", wilderness: "natur" };
const PHOTO_CATEGORY: Record<string, string> = {
  cafe: "Kafé",
  barber: "Barbering & herrfrisering",
  wilderness: "Vildmarkshotell",
};

function bankFor(site: QuickSite): Bank {
  const template = String(site.template);
  const key = PHOTO_THEME[template] ?? template;
  return Object.hasOwn(BANKS, key) ? BANKS[key] : GENERIC;
}

function isThemed(site: QuickSite): site is ThemedQuickSite {
  return typeof (site as Partial<ThemedQuickSite>).category === "string";
}

/**
 * The draft's stand-ins when the register says nothing (`quick-site-themed.ts`):
 * the placeholder offer and the neutral theme's label. The test holds them together.
 */
const PLACEHOLDER_OFFERING = "Vårt erbjudande";
const NEUTRAL_CATEGORY = "Företag";

/** «Bygg» under the industry «Bygg & snickeri»: the draft's offer made from the industry label itself. */
function saysNothingNew(title: string, category: string | null): boolean {
  if (category === null) return false;
  const [label, word] = [category.toLocaleLowerCase("sv-SE"), title.toLocaleLowerCase("sv-SE")];
  return label === word || label.split(/[^\p{L}\d-]+/u).includes(word);
}

function oneLine(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

function brandName(companyName: string): string {
  const name = companyName.replace(/\s+/g, " ").trim();
  return name.replace(/\s+AB$/iu, "").trim() || name;
}

function focusChoices(site: QuickSite, bank: Bank): AlinaChoice[] {
  const choices: AlinaChoice[] = [];
  const seen = new Set<string>();
  site.offerings.slice(0, 4).forEach((offering, index) => {
    // A draft stored before contact details were kept out of the offer can carry one in a title.
    const label = oneLine(withoutContacts(offering.title ?? ""), 80);
    const key = label.toLocaleLowerCase("sv-SE");
    if (!label || seen.has(key)) return;
    seen.add(key);
    choices.push({ id: `offering-${index}`, label });
  });
  if (choices.length < 2) {
    for (const [id, label] of bank.focus) {
      if (choices.length >= 3) break;
      const key = label.toLocaleLowerCase("sv-SE");
      if (seen.has(key)) continue;
      seen.add(key);
      choices.push({ id, label });
    }
  }
  return choices;
}

export function buildAlinaQuestions(site: QuickSite): AlinaQuestion[] {
  const bank = bankFor(site);
  const questions: Array<Omit<AlinaQuestion, "position">> = [
    {
      id: "focus",
      prompt: "Vad ska besökarna se först?",
      choices: focusChoices(site, bank),
      freeTextLabel: "Eller skriv vad som ska synas först",
      freeTextPlaceholder: bank.focusPlaceholder,
      promptLabel: "Lyft fram först",
    },
    {
      id: "action",
      prompt: "Vad ska besökarna helst göra på sajten?",
      choices: bank.actions.map((action) =>
        typeof action === "string"
          ? { id: action, label: ACTION_LABEL[action] }
          : { id: action[0], label: action[1] },
      ),
      suggestedChoiceId: typeof bank.actions[0] === "string" ? bank.actions[0] : bank.actions[0][0],
      freeTextLabel: "Eller skriv vad besökarna ska kunna göra",
      freeTextPlaceholder: bank.actionPlaceholder,
      promptLabel: "Besökaren ska kunna",
    },
    {
      id: "edge",
      prompt: bank.edgePrompt,
      choices: bank.edge.map(([id, label]) => ({ id, label })),
      freeTextLabel: "Eller beskriv med egna ord",
      freeTextPlaceholder: bank.edgePlaceholder,
      promptLabel: bank.edgePrompt === DIFFER ? "Det som skiljer oss" : "Känslan på sajten",
    },
  ];
  return questions
    .filter((question) => question.choices.length >= 2)
    .slice(0, ALINA_MAX_QUESTIONS)
    .map((question, index) => ({ ...question, position: (index + 1) as 1 | 2 | 3 }));
}

export function buildAlinaIntro(site: QuickSite, options?: AlinaStartOptions): AlinaIntro {
  const companyName = site.companyName.replace(/\s+/g, " ").trim();
  const brand = brandName(companyName);
  const rawCategory = isThemed(site) ? site.category : PHOTO_CATEGORY[String(site.template)];
  const categoryLabel = rawCategory ? oneLine(rawCategory, 80).replace(/[.!?]+$/u, "") || null : null;
  const place = isThemed(site) && site.place ? oneLine(site.place, 40) : null;
  // Greeted by first name (H30 PR B), she names the company in the draft line instead.
  const firstName = options?.personal ? options.contactFirstName : undefined;
  // Says at once what the greyed page is: a first sketch of their site, from the register.
  const draft = firstName
    ? `Jag har gjort en första skiss till sajten för ${brand} utifrån registret`
    : "Jag har gjort en första skiss till er sajt utifrån registret";
  const known = categoryLabel && place
    ? `${draft}: ${categoryLabel} i ${place}.`
    : categoryLabel
      ? `${draft}: ${categoryLabel}.`
      : place
        ? `${draft}, där ni finns i ${place}.`
        : `${draft}.`;
  const founded = isThemed(site) && site.founded ? oneLine(site.founded, 10) : null;
  // Only what the register said: not the draft's placeholder, and not the industry once more.
  const activities = site.offerings
    .map((offering) => oneLine(withoutContacts(offering.title ?? ""), 40))
    .filter((title) => title && title !== PLACEHOLDER_OFFERING && !saysNothingNew(title, categoryLabel))
    .slice(0, 3);
  const facts = [
    categoryLabel && !(String(site.template) === "original" && categoryLabel === NEUTRAL_CATEGORY) ? { label: "Bransch", value: categoryLabel } : null,
    place ? { label: "Ort", value: place } : null,
    founded ? { label: "Registrerat", value: founded } : null,
    activities.length > 0 ? { label: "Verksamhet", value: activities.join(", ") } : null,
  ].filter((fact): fact is { label: string; value: string } => fact !== null);
  return { companyName, categoryLabel, place, lines: [`Hej ${firstName ?? brand}, jag är Alina.`, known], facts };
}

export function buildAlinaStart(site: QuickSite, options?: AlinaStartOptions): AlinaStart {
  const start: AlinaStart = {
    intro: buildAlinaIntro(site, options),
    questions: buildAlinaQuestions(site),
    planTheme: String(site.template),
    ...(isThemed(site) && site.variant ? { planVariant: site.variant } : {}),
  };
  return options?.personal ? { ...start, personal: true } : start;
}

const FIRST_NAME = /^\p{L}+(?:[-’']\p{L}+)*$/u;

/**
 * First words of a contact field that are a role, a title, a department or a
 * greeting, not a person's first name. Small letters, compared per `sv-SE`.
 */
const NOT_A_FIRST_NAME = new Set([
  "admin", "administration", "administratör", "advokat", "ansvarig", "att", "attn", "bokning", "bokningar",
  "butik", "butiken", "butikschef", "ceo", "cfo", "chef", "chefen", "cto", "delägare", "disponent", "doktor", "dr",
  "driftchef", "ej", "ekonomi", "ekonomiansvarig", "ekonomiavdelningen", "ekonomichef", "familj", "familjen",
  "firma", "firman", "firmatecknare", "fru", "fröken", "föreståndare", "försäljning", "förvaltare", "grundare",
  "hallå", "hej", "hejsan", "herr", "hr", "info", "information", "ing", "ingenjör", "innehavare", "kansli",
  "kansliet", "kassör", "kontakt", "kontakta", "kontaktperson", "kontor", "kontoret", "kundservice", "kundsupport",
  "kundtjänst", "ledamot", "ledning", "ledningen", "marknad", "marknadschef", "mr", "mrs", "ms", "mvh", "namn",
  "okänd", "order", "ordförande", "partner", "personal", "platschef", "prof", "professor", "reception",
  "receptionen", "receptionist", "rektor", "revisor", "saknas", "sekreterare", "service", "sir", "styrelse",
  "styrelseledamot", "styrelsen", "styrelseordförande", "support", "suppleant", "sälj", "säljare", "säljchef",
  "team", "teamet", "test", "the", "vd", "verkstad", "verkstaden", "verksamhetschef", "vice", "växel", "växeln",
  "ägare", "ägaren",
]);

function wordKey(value: string): string {
  return value.normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase("sv-SE");
}

/**
 * The contact person's first name for Alina's greeting (H30 PR B), or nothing.
 * A wrong name said aloud is worse than no name, so the rule is strict and the
 * neutral greeting is the fallback. Like the talserver's `FIRST_NAME`
 * (`scripts/alina/server.py`): the first word, letters with optional parts
 * after a hyphen or apostrophe, 2–30 characters. The field often holds only
 * the first name (`firstName` in `agent-brief.ts` reads it the same way), so
 * one word is enough. An all-caps word of at most three letters (VD, AB, CEO)
 * is a title, and so is a first word in `NOT_A_FIRST_NAME` (Info, Styrelsen,
 * Herr). The rule cannot tell a surname written first («Svensson Anna»), or a
 * role word outside the list, from a first name. A word in only capitals or only small letters gets an
 * initial capital per part (`JAKOB`, `jakob` → `Jakob`); mixed case is kept. A
 * contact that is the company's name, or starts with the company name's first
 * word, is not a person's name.
 */
export function alinaContactFirstName(
  contactName: string | null | undefined,
  companyName: string | null | undefined,
): string | undefined {
  const contact = (contactName ?? "").normalize("NFC").replace(/\s+/g, " ").trim();
  const word = contact.split(" ")[0] ?? "";
  const length = Array.from(word).length;
  if (!FIRST_NAME.test(word) || length < 2 || length > 30) return undefined;
  const upper = word.toLocaleUpperCase("sv-SE");
  const lower = word.toLocaleLowerCase("sv-SE");
  if ((word === upper && length <= 3) || NOT_A_FIRST_NAME.has(lower)) return undefined;
  const company = wordKey(companyName ?? "");
  if (company && (wordKey(contact) === company || lower === company.split(" ")[0])) return undefined;
  if (word !== upper && word !== lower) return word;
  return lower.replace(/(^|[-’'])(\p{L})/gu, (_match, mark: string, letter: string) => mark + letter.toLocaleUpperCase("sv-SE"));
}

/**
 * The start the campaign mail's page shows when `ALINA_AVATAR_AUDIENCE`
 * includes `campaign` (H30 PR B). The speech route rebuilds the same start to
 * check what Alina may say. The first name stays here: it never reaches the
 * proposal (`QuickSite`) or the build prompt (`alina-start-prompt.ts`, D3).
 */
export function buildPersonalAlinaStart(
  site: QuickSite,
  page: { contact_name?: string | null; company_name: string },
): AlinaStart {
  return buildAlinaStart(site, {
    personal: true,
    contactFirstName: alinaContactFirstName(page.contact_name, page.company_name),
  });
}

/**
 * What happens next, and that it is free while a free change is left (the first
 * build uses the invitation's first free change, `quick_followup_1`). Shared by
 * the panel and the speech route's script (H30 PR B).
 */
export function alinaQuestionCountText(count: number, free: boolean, personal?: boolean): string {
  const word = count === 1 ? "en kort fråga" : `${count === 2 ? "två" : "tre"} korta frågor`;
  const skip = count === 1 ? "frågan" : "det som inte passar";
  if (personal) {
    if (!free) return `Först har jag bara ${word} om vad sajten ska lyfta fram. Ni kan hoppa över ${skip}.`;
    return `Först har jag bara ${word}, så att anpassningen blir så bra som möjligt. Bygget kostar inget, och ni kan hoppa över ${skip}.`;
  }
  // No free change left: the build does not start by itself, so no build promise.
  if (!free) return `Jag har ${word} om vad sajten ska lyfta fram. Ni kan hoppa över ${skip}.`;
  return `Jag har ${word}, sedan bygger jag en riktig första version. Bygget kostar inget, och ni kan hoppa över ${skip}.`;
}

/** Alina's last line once the questions are done (the panel shows it, the scene may say it). */
export const ALINA_CLOSING_LINES = {
  /** No free change left: the builder opens, nothing is built by itself. */
  open: "Tack. Skissen öppnas i byggaren, där ni kan fortsätta.",
  /**
   * Every question skipped, or none asked. The build starts from scratch with the
   * sketch as a reference (`draft-version.ts`), so it never says it builds on it.
   */
  asIs: "Då gör jag en första riktig version åt er, med skissen som förlaga.",
  answered: "Tack, nu vet jag vad jag ska bygga vidare på. Jag gör en första riktig version av sajten åt er.",
} as const;

export function alinaClosingLine(free: boolean, answered: boolean): string {
  if (!free) return ALINA_CLOSING_LINES.open;
  return answered ? ALINA_CLOSING_LINES.answered : ALINA_CLOSING_LINES.asIs;
}
