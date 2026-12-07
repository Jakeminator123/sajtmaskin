import type { QuickSite } from "./quick-site";
import type { ThemedQuickSite } from "./quick-site-themed";

/**
 * Alinas frågor på förslagssidan i direktlänksflödet (ägarbeslut D2,
 * 2026-12-07): fasta per branschtema, högst tre, utan modellanrop och utan
 * kostnad. Frågorna byggs ur det sparade förslaget, så den första frågan kan
 * erbjuda företagets egna registrerade verksamheter som snabbval.
 *
 * Modulen är klientsäker: den importerar bara typer från förslagsmodulerna, så
 * bilddata och renderare aldrig följer med till webbläsaren. Servern bygger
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
};
export type AlinaStart = { intro: AlinaIntro; questions: AlinaQuestion[] };

type ActionId = "ring" | "boka" | "offert" | "hitta" | "handla" | "fraga";
type Bank = {
  /** Fylls på när företaget har färre än två egna verksamheter. */
  focus: ReadonlyArray<readonly [string, string]>;
  /** Handlingarna i temats ordning, med valfri egen etikett. */
  actions: ReadonlyArray<ActionId | readonly [ActionId, string]>;
  edgePrompt: string;
  edge: ReadonlyArray<readonly [string, string]>;
  edgePlaceholder: string;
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
    edgePlaceholder: "Till exempel att ni har egna snickare",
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
  },
  industri: {
    focus: [["tjanster", "Vad vi tillverkar och levererar"], ["kapacitet", "Maskiner och kapacitet"], ["branscher", "Branscher vi arbetar med"]],
    actions: ["offert", "fraga", "ring", "hitta"],
    edgePrompt: DIFFER,
    edge: [
      ["precision", "Precision och kvalitet"],
      ["leveranssakerhet", "Leveranssäkerhet"],
      ["flexibilitet", "Flexibla serier"],
      ["certifiering", "Certifierade processer"],
    ],
    edgePlaceholder: "Till exempel att ni klarar korta serier",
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
  },
  mat: {
    focus: [["meny", "Menyn"], ["oppettider", "Öppettider och läge"], ["miljon", "Miljön"]],
    actions: [["boka", "Boka bord"], "hitta", "ring", "fraga"],
    edgePrompt: DIFFER,
    edge: [
      ["hemlagat", "Hemlagat från grunden"],
      ["lokala-ravaror", "Lokala råvaror"],
      ["miljon", "Miljön och stämningen"],
      ["personligt", "Personligt bemötande"],
    ],
    edgePlaceholder: "Till exempel att ni bakar allt själva",
  },
  natur: {
    focus: [["aktiviteter", "Aktiviteter och upplevelser"], ["platsen", "Platsen"], ["priser-sasong", "Säsong och bokning"]],
    actions: [["boka", "Boka"], "fraga", "hitta", "ring"],
    edgePrompt: DIFFER,
    edge: [
      ["naturen", "Naturen runt omkring"],
      ["erfarenhet", "Erfarna guider och ledare"],
      ["lugn", "Lugn och avkoppling"],
      ["aventyr", "Äventyr och fart"],
    ],
    edgePlaceholder: "Till exempel att ni ligger vid vattnet",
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
  },
  transport: {
    focus: [["tjanster", "Våra tjänster"], ["omrade", "Var vi kör"], ["fordon", "Fordon och utrustning"]],
    actions: [["boka", "Boka en resa eller transport"], "ring", "offert", "fraga"],
    edgePrompt: DIFFER,
    edge: [
      ["punktlighet", "Punktlighet"],
      ["dygnet-runt", "Vi kör dygnet runt"],
      ["trygghet", "Trygga och vana förare"],
      ["lokalt", "Lokal kännedom"],
    ],
    edgePlaceholder: "Till exempel att ni har fordon för rullstol",
  },
  utbildning: {
    focus: [["kurser", "Kurser och upplägg"], ["om-oss", "Vilka vi är"], ["resultat", "Vad deltagarna får med sig"]],
    actions: [["boka", "Anmäla sig eller boka"], "fraga", "ring", "offert"],
    edgePrompt: DIFFER,
    edge: [
      ["erfarna-ledare", "Erfarna ledare"],
      ["praktiskt", "Praktiskt och konkret"],
      ["sma-grupper", "Små grupper"],
      ["anpassat", "Upplägg efter behov"],
    ],
    edgePlaceholder: "Till exempel att ni utbildar på plats hos kunden",
  },
  vard: {
    focus: [["behandlingar", "Behandlingar och tjänster"], ["om-oss", "Vilka vi är"], ["mottagningen", "Mottagningen"]],
    actions: [["boka", "Boka en tid"], "ring", "hitta", "fraga"],
    edgePrompt: DIFFER,
    edge: [
      ["omtanke", "Omtanke och tid för varje kund"],
      ["erfarenhet", "Lång erfarenhet"],
      ["lugn-miljo", "En lugn miljö"],
      ["tillganglighet", "Lätt att få en tid"],
    ],
    edgePlaceholder: "Till exempel att ni har kvällstider",
  },
};

/** Fotomallarna hör till ett av branschtemana. */
const PHOTO_THEME: Record<string, string> = { cafe: "mat", barber: "service", wilderness: "natur" };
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
    const label = oneLine(offering.title ?? "", 80);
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
      freeTextPlaceholder: "Till exempel det ni säljer mest av",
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
      freeTextLabel: "Eller skriv vad besökarna ska kunna göra",
      freeTextPlaceholder: "Till exempel beställa en provsmakning",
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

export function buildAlinaIntro(site: QuickSite): AlinaIntro {
  const companyName = site.companyName.replace(/\s+/g, " ").trim();
  const brand = brandName(companyName);
  const rawCategory = isThemed(site) ? site.category : PHOTO_CATEGORY[String(site.template)];
  const categoryLabel = rawCategory ? oneLine(rawCategory, 80).replace(/[.!?]+$/u, "") || null : null;
  const place = isThemed(site) && site.place ? oneLine(site.place, 40) : null;
  // Says at once what the greyed page is: a first draft of their website, from the register.
  const draft = "Jag har gjort ett första utkast till er hemsida utifrån registret";
  const known = categoryLabel && place
    ? `${draft}: ${categoryLabel} i ${place}.`
    : categoryLabel
      ? `${draft}: ${categoryLabel}.`
      : place
        ? `${draft}, där ni finns i ${place}.`
        : `${draft}.`;
  return { companyName, categoryLabel, place, lines: [`Hej ${brand}, jag är Alina.`, known] };
}

export function buildAlinaStart(site: QuickSite): AlinaStart {
  return { intro: buildAlinaIntro(site), questions: buildAlinaQuestions(site) };
}
