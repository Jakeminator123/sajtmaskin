import { uWordRegex } from "@/lib/utils/unicode-word-boundary";

export interface OpenClawChatMessageLike {
  role?: string | null;
  content?: string | null;
}

export type OpenClawCodeContextMode = "none" | "light" | "manifest" | "full";
export type OpenClawRoutingIntent = "general" | "review" | "greeting" | "explanation" | "complex_build";

export const OPENCLAW_ROUTING_STRATEGY = "internal_review_escalation";

/**
 * En term är antingen en ren delsträng (billigast, räcker för fraser) eller en
 * regex för de ord som inte får träffa inuti ett större ord.
 */
type ContextTerm = string | RegExp;

const FULL_CODE_CONTEXT_TERMS = [
  "läs koden",
  "lasa koden",
  "gå igenom koden",
  "ga igenom koden",
  "gå igenom allt",
  "ga igenom allt",
  "granska allt",
  "granska hela projektet",
  "granska hela kodbasen",
  "hela repot",
  "hela koden",
  "alla filer",
  "hela projektet",
  "hela kodbasen",
  "granska koden",
  "analysera koden",
  "review the code",
  "read the code",
  "read all files",
  "source code",
] as const;

const MANIFEST_CODE_CONTEXT_TERMS = [
  "vilken fil",
  "vilka filer",
  "var ligger",
  "var finns",
  "where is",
  "which file",
  "which files",
  "file handles",
  "komponent",
  "component",
  "funktion",
  "function",
  "klass",
  "class",
  "kodstruktur",
  "projektstruktur",
  ".tsx",
  ".ts",
  ".jsx",
  ".js",
  ".css",
  ".json",
] as const;

/**
 * H23: «kod» som delsträng träffade «rabattkod», «postkod» och «barcode», och
 * turen fick då bara kodutdraget från den öppna sidan i stället för manifestet
 * eller hela koden. Ordet läses som helt ord, med böjning och de vanliga
 * sammansättningarna («koden», «källkod», «kodraden», «koda»). Ett ord med
 * bindestreck («QR-kod») träffar fortfarande.
 */
const CODE_WORD = uWordRegex(
  String.raw`(?:käll|kall)?kod(?:en|er|erna|ens|a|ar|at|ning|ningen)?|kod(?:rad|block|bas|fil|exempel)\p{L}*|code`,
  "u",
);

const LIGHT_CODE_CONTEXT_TERMS: readonly ContextTerm[] = [
  CODE_WORD,
  "kodsnutt",
  "snutt",
  "förklara",
  "forklara",
  "what does",
  "debug",
  "bugg",
  "bug",
  "error",
  // «fel» står inte här: ett fel som helt ord är redan granskning (ERROR_WORD)
  // och avgörs före den här listan. Som delsträng träffade det bara «våffel».
  "stacktrace",
  "stack trace",
  "varför funkar",
  "varfor funkar",
  "senaste prompt",
  "latest prompt",
  "senaste svar",
  "senaste output",
  "current output",
];

/**
 * Edit-mode (OC_EDIT): small, concrete change intents — not review/debug.
 * Matchningen är substring-baserad (se {@link hasAnyTerm}), så termerna måste
 * tåla att ligga inuti andra ord: bara "text" skulle träffa "kontext" och ge
 * kodkontext på en ren fråga.
 */
const EDIT_CODE_CONTEXT_TERMS = [
  "byt",
  "ändra",
  // ASCII-formen "andra" är struken: den träffar det vanliga ordet *andra*
  // ("den andra sidan") och gav kodkontext på en ren fråga — samma skäl som
  // att "text" ströks, det träffade "kontext". En diakritlös ändringsbegäran
  // fångas i praktiken av substantiven nedan ("andra fargen pa knappen").
  "uppdatera",
  "justera",
  "ta bort",
  "lägg till",
  "flytta",
  "rubrik",
  "färg",
  "farg",
  // "knapp" träffar "knappt" ("det funkar knappt"), som inte är en ändring.
  "knappen",
  "knappar",
  "change",
  "replace",
  "update",
  "remove",
] as const;

/**
 * "review" ligger inuti "preview" — produktens allra vanligaste ord. Utan den
 * här vakten blev "hur lång tid tar previewen?" review-intent, vilket både
 * eskalerade till det starka agentmålet och drog in fynd-/tidslinje-block.
 * Bara vänsterkanten är bunden, så "reviewa koden" träffar fortfarande.
 */
const REVIEW_WORD = /(?<![\p{L}\p{N}_])review/u;

/**
 * H23: "fel" som delsträng träffade "våffel", "Felix", "Ofelia" och
 * "Rosenfeld", så en fråga om våffelcaféet blev granskning och gick till den
 * starka modellen. Ordet läses nu som helt ord (`uWordRegex`): "fel" ensamt eller
 * sist i en sammansättning, med böjning ("stavfel", "felet", "404-fel"), eller
 * först i en sammansättning ("felmeddelande", "felaktig"). Ord på "-ffel"
 * (våffel, gaffel) och namn på "Feli-" (Felix, Felicia, Felipe) träffar inte.
 */
const ERROR_WORD = uWordRegex(
  String.raw`(?:\p{L}*(?<!f))?fel(?:et|en|ets|ens)?|fel(?!i[xcpk])\p{L}+`,
  "u",
);

// Match the entire turn. A greeting followed by a build or review request needs normal routing.
const GREETING = /^(?:(?:hej|hejsan|hallå|tjena|hello|hi|hey)[!,.?\s]*)?(?:hur (?:är|ar) läget|hur är det med dig|hur mår du|how are you)[!.?\s]*$|^(?:hej|hejsan|hallå|tjena|hello|hi|hey)[!.?\s]*$/u;

const EXPLANATION = /^(?:vad (?:är|betyder)|hur fungerar|what (?:is|does)|how does)\s/u;
const ACTION_VERB = /(?<![\p{L}\p{N}_])(?:bygg|skapa|ändra|byt|uppdatera|lägg|ta bort|fixa|gör|build|create|change|update|add|remove|fix)(?![\p{L}\p{N}_])/u;

const BUILD_VERB = /(?<![\p{L}\p{N}_])(?:bygg(?:a)?|skapa|utveckla|implementera|build|implement|develop)(?![\p{L}\p{N}_])/u;
const COMPLEX_BUILD = /(?:avancerad|komplex|komplicerad|realtid|fleranvändar|behörighetsmodell|multi-tenant|real[- ]time|role-based|complex|distributed)/u;

const REVIEW_INTENT_TERMS = [
  "rotorsak",
  "root cause",
  "felsök",
  "troubleshoot",
  "granska",
  REVIEW_WORD,
  "debug",
  "bugg",
  "bug",
  ERROR_WORD,
  "vad kan förbättras",
  "vad kan forbattras",
  "vad borde jag ändra",
  "vad borde jag andra",
  "vad ska jag ändra",
  "vad ska jag andra",
  "forbattringsforslag",
  "förbättringsförslag",
  "recommend improvements",
  "suggest improvements",
  "what can be improved",
  "what should i change",
  "senaste prompt",
  "latest prompt",
  "senaste svar",
  "senaste output",
  "current output",
] as const;

function normalizeIntentText(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

function hasAnyTerm(text: string, terms: readonly ContextTerm[]): boolean {
  return terms.some((term) => (typeof term === "string" ? text.includes(term) : term.test(text)));
}

export function getLatestOpenClawUserText(
  messages: OpenClawChatMessageLike[],
): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message?.role !== "user") continue;
    if (typeof message.content !== "string") continue;
    const normalized = normalizeIntentText(message.content);
    if (normalized) return normalized;
  }
  return "";
}

export function decideOpenClawRoutingIntent(params: {
  messages: OpenClawChatMessageLike[];
}): OpenClawRoutingIntent {
  const latestUserText = getLatestOpenClawUserText(params.messages);
  if (GREETING.test(latestUserText)) return "greeting";
  if (!latestUserText) return "general";
  if (hasAnyTerm(latestUserText, REVIEW_INTENT_TERMS)) return "review";
  if (BUILD_VERB.test(latestUserText) && COMPLEX_BUILD.test(latestUserText)) return "complex_build";
  if (EXPLANATION.test(latestUserText) && !ACTION_VERB.test(latestUserText)) return "explanation";
  return "general";
}

export function decideOpenClawCodeContextMode(params: {
  messages: OpenClawChatMessageLike[];
  page?: unknown;
  chatId?: unknown;
  currentCode?: unknown;
  /** Debug-mode (OC_DEBUG): unlock full code context whenever a chat is open,
   * bypassing the keyword/intent gating so OpenClaw always sees the project. */
  debug?: boolean;
  /** Edit-mode (OC_EDIT): unlock bounded (manifest/light) code context when the
   * latest user message expresses a concrete edit intent. Does not bypass to
   * full — that remains debug-only. */
  edit?: boolean;
  /**
   * Kodnavigering (plan 2026-10-22): en ägarverifierad builderchatt får alltid
   * minst manifestet, så agenten kan be om filer med `read_files` i stället för
   * att gissa. Höjer aldrig till `full`; det förblir uttryckligt/debug.
   */
  navigate?: boolean;
}): OpenClawCodeContextMode {
  const { messages, page, chatId, currentCode, debug, edit, navigate } = params;
  const latestUserText = getLatestOpenClawUserText(messages);
  if (!latestUserText || GREETING.test(latestUserText)) return "none";

  const onBuilderPage = page === "builder";
  const hasChatId = typeof chatId === "string" && chatId.trim().length > 0;
  const hasCurrentCode =
    typeof currentCode === "string" && currentCode.trim().length > 0;

  if (!onBuilderPage || (!hasChatId && !hasCurrentCode)) {
    return "none";
  }

  if (debug) {
    if (hasChatId) return "full";
    if (hasCurrentCode) return "light";
  }

  if (hasAnyTerm(latestUserText, FULL_CODE_CONTEXT_TERMS)) {
    if (hasChatId) return "full";
    if (hasCurrentCode) return "light";
    return "none";
  }

  if (hasAnyTerm(latestUserText, MANIFEST_CODE_CONTEXT_TERMS)) {
    if (hasChatId) return "manifest";
    if (hasCurrentCode) return "light";
    return "none";
  }

  // Efter FULL/MANIFEST, aldrig före: edit-läget ger bara avgränsad kontext, så
  // en prompt som både ber om granskning och en ändring ("granska koden och byt
  // rubriken") måste behålla sin fulla kontext i stället för att nedgraderas.
  if (edit && hasAnyTerm(latestUserText, EDIT_CODE_CONTEXT_TERMS)) {
    if (hasChatId) return "manifest";
    if (hasCurrentCode) return "light";
    return "none";
  }

  if (decideOpenClawRoutingIntent({ messages }) === "review") {
    if (hasChatId) return "manifest";
    if (hasCurrentCode) return "light";
    return "none";
  }

  if (hasAnyTerm(latestUserText, LIGHT_CODE_CONTEXT_TERMS)) {
    if (hasCurrentCode) return "light";
    if (hasChatId) return "manifest";
  }

  // Sist, efter alla starkare lägen: navigeringsgolvet. Manifestet är billigt
  // (namn, typ, storlek) och är det som gör read_files möjligt.
  if (navigate && hasChatId) return "manifest";

  return "none";
}

/**
 * PR-10 i ordvalsplanen (`alinaContextModel`, rad 60): samma beslut som
 * {@link decideOpenClawCodeContextMode} men utan kundens ord, för skuggloggen.
 * Ändrar inget val. Golvet är manifestet för en ägarverifierad chatt (resten
 * läser Alina med `read_files`); hela koden bara i debug, eller när sajten är
 * liten (H23, storlek, avgörs senare i `buildOpenClawContextSystemMessage`).
 * Utan ord känns en hälsning inte igen.
 */
export function decideOpenClawCodeContextModeWithoutWords(params: {
  hasCustomerText: boolean;
  page?: unknown;
  chatId?: unknown;
  currentCode?: unknown;
  debug?: boolean;
  edit?: boolean;
  navigate?: boolean;
}): OpenClawCodeContextMode {
  const { hasCustomerText, page, chatId, currentCode, debug, edit, navigate } = params;
  if (!hasCustomerText) return "none";
  const hasChatId = typeof chatId === "string" && chatId.trim().length > 0;
  const hasCurrentCode = typeof currentCode === "string" && currentCode.trim().length > 0;
  if (page !== "builder" || (!hasChatId && !hasCurrentCode)) return "none";
  if (debug) return hasChatId ? "full" : "light";
  if ((navigate || edit) && hasChatId) return "manifest";
  if (edit && hasCurrentCode) return "light";
  return "none";
}
