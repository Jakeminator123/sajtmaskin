/**
 * En input, två mottagare: builderns komposer skickar antingen till
 * byggmotorn (generering → ny version) eller till Sajtagenten (OpenClaw).
 *
 * Beslutet är deterministiskt och billigt — ingen LLM. Reglerna följer
 * planen `docs/plans/avklarat/2026-10-22-en-chatt-sajtagenten/`:
 *
 * - En fråga förblir en fråga: frågetecken, frågeord och granskningsverb går
 *   till agenten.
 * - En uttrycklig ändringsinstruktion («byt knapptexten till Boka tid») går
 *   direkt till byggmotorn.
 * - Första bygget (ingen chatt ännu) går alltid till byggmotorn: det finns
 *   ingen sajt att fråga om, och beställningen är skälet till besöket.
 * - En fråga blir aldrig tyst ett bygge. Saknas agentvägen (okonfigurerad,
 *   otillgänglig eller bilaga) blockeras utskicket med ett skäl som komposern
 *   visar, och utkastet ligger kvar (UX-05/06, 2026-11-11).
 * - Oklart → agenten. Verkställande i Auto kräver en beställning eller
 *   ett entydigt valt åtgärdsförslag.
 *
 * Ordmatchning använder Unicode-gränser (`uWordRegex`) så svenska ord med
 * å/ä/ö matchar (unicode-regex.mdc).
 */

import { uWord, uWordRegex } from "@/lib/utils/unicode-word-boundary";
import { isExplicitOpenClawWebSearch, requestedSourcePageUrl } from "@/lib/openclaw/source-page";
import { parseArmingDirective, parseStopDirective } from "@/lib/openclaw/debug/armed-mandate";
import { OPENCLAW_CHAT_MAX_CONTENT_CHARS } from "@/lib/openclaw/message-validation";
import { hasRegistrySiteOrder, registryAdviceKind } from "@/lib/openclaw/registry-advice";

export type ComposerMode = "auto" | "agent" | "build";
export type ComposerRoute = "agent" | "build" | "blocked";
export type ComposerIntent = "agent" | "build" | "unsure";

export const COMPOSER_MODES: readonly ComposerMode[] = ["auto", "agent", "build"];

export const COMPOSER_MODE_META: Record<ComposerMode, { label: string; title: string }> = {
  auto: { label: "Auto", title: "Frågor besvaras av Alina, ändringar skapar en ny version" },
  agent: { label: "Fråga", title: "Alina svarar, granskar och föreslår. Sajten ändras inte." },
  build: { label: "Bygg", title: "Byggmotorn ändrar sajten och sparar en ny version" },
};

export function isComposerMode(value: unknown): value is ComposerMode {
  return typeof value === "string" && (COMPOSER_MODES as readonly string[]).includes(value);
}

/** Frågeord och samtalsöppningar — texten börjar med något av dessa. */
const QUESTION_OPENERS = uWordRegex(
  [
    "vad",
    "hur",
    "varför",
    "varfor",
    "när",
    "nar",
    "vilken",
    "vilka",
    "vilket",
    "vem",
    "vart",
    "kan du förklara",
    "kan du forklara",
    "kan du berätta",
    "kan du beratta",
    "förklara",
    "forklara",
    "berätta",
    "beratta",
    "finns det",
    "är det",
    "ar det",
    "borde",
    "ska jag",
    "bör jag",
    "bor jag",
    "tycker du",
    "vad tycker",
    "what",
    "how",
    "why",
    "which",
    "when",
    "who",
    "where",
    "explain",
    "should i",
    "can you explain",
    "is it",
    "are there",
    "does",
    "do you",
  ].join("|"),
  "iu",
);

/** Granskning, bedömning och diskussion — var som helst i texten. */
const REVIEW_TERMS = uWordRegex(
  [
    "granska",
    "läs koden",
    "läsa koden",
    "läs igenom",
    "läsa igenom",
    "read the code",
    "beskriv",
    "beskriva",
    "föreslå",
    "buggranska",
    "kontrollera",
    "kolla igenom",
    "kolla om",
    "kolla på",
    "kolla pa",
    "titta på",
    "titta pa",
    "analysera",
    "bedöm",
    "bedom",
    "utvärdera",
    "utvardera",
    "feedback",
    "åsikt",
    "asikt",
    "tycker du",
    "förbättras",
    "forbattras",
    "innan publicering",
    "innan jag publicerar",
    "före publicering",
    "fore publicering",
    "redo att publicera",
    "review",
    "audit",
    "evaluate",
    "assess",
    "what can be improved",
    "any issues",
  ].join("|"),
  "iu",
);

/** Longest first: object extraction must consume "byt ut", not only "byt". */
const BUILD_OPENERS = uWordRegex(
  [
    "bygg",
    "skapa",
    "lägg till",
    "lagg till",
    "lägg in",
    "lagg in",
    "ta bort",
    "byt",
    "byt ut",
    "ändra",
    // ASCII-formen "andra" är struken med flit: den träffar det vanliga ordet
    // *andra* («Andra sidan ser konstig ut») och skulle starta ett bygge på
    // ett klagomål. En diakritlös ändringsbegäran fångas av substantiven.
    "uppdatera",
    "justera",
    "flytta",
    "ersätt",
    "ersatt",
    "centrera",
    "förstora",
    "forstora",
    "förminska",
    "forminska",
    "gör om",
    "gor om",
    "gör",
    "gor",
    "fixa",
    "laga",
    "rätta",
    "ratta",
    "infoga",
    "implementera",
    "designa",
    "styla",
    "färga",
    "farga",
    "döp om",
    "dop om",
    "sätt",
    "satt",
    "make",
    "add",
    "remove",
    "delete",
    "change",
    "update",
    "replace",
    "build",
    "create",
    "redesign",
    "move",
    "rename",
    "set",
    "fix",
    "insert",
    "implement",
  ].sort((a, b) => b.length - a.length).join("|"),
  "iu",
);

/** Ändringsverb var som helst i texten (svagare signal än en öppning). */
const BUILD_TERMS = uWordRegex(
  [
    "lägg till",
    "lagg till",
    "ta bort",
    "byt ut",
    "byt",
    "ändra",
    "uppdatera",
    "ersätt",
    "ersatt",
    "flytta",
    "gör om",
    "gor om",
    "add",
    "remove",
    "change",
    "replace",
    "redesign",
  ].join("|"),
  "iu",
);

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function isSocialMessage(text: string): boolean {
  return /^(?:(?:hej(?: hej)?|hejsan|hallå|god morgon|god kväll|hi|hello)(?:[\s,!]+(?:hur (?:är läget|mår du)|how are you))?|hur (?:är läget|mår du)|tack(?: så mycket)?|thanks|thank you|how are you)[\s.!?？]*$/iu.test(text.trim());
}

function firstSiteRequest(text: string): { target: string; canReferToBuild: boolean } | null {
  const request = normalize(text).replace(/^(?:(?:ja|okej|yes|ok|okay|hej|hi|snälla|vänligen|please)[\s,.!]+)+/iu, "");
  const polite = POLITE_BUILD_REQUEST.exec(request);
  const opener = polite ?? /^(?:bygg|skapa|gör|designa|build|create|make|design)\s+/iu.exec(request);
  if (!opener || !/(?:bygg(?:a)?|skapa|gör(?:a)?|designa?|build|create|make)$/iu.test(opener[0].trim())) return null;
  return {
    target: request.slice(opener[0].length).trim(),
    canReferToBuild: /(?:bygg(?:a)?|skapa|build|create)$/iu.test(opener[0].trim()),
  };
}

function refersToDiscussedSite(target: string): boolean {
  const pronoun = /^(?:den|det|så|it|that)(?:[\s,.!?？]*$|[\s,]+(?:tack|nu|sedan|precis|gärna|med|utan|enligt|utifrån|som|för|please|now|with|without|according|as|for)(?=[\s,.!?？]|$))/iu;
  const discussion = /(?:enligt|utifrån) (?:ditt |vårt |vår |ert |den |det )?(?:förslag(?:et)?|diskussion(?:en)?|samtal(?:et)?)|som (?:vi diskuterade|vi pratade om|du föreslog)|as (?:discussed|you suggested)/iu;
  if (pronoun.test(target)) return true;
  const reference = discussion.exec(target);
  if (!reference) return false;
  const namedObject = target.slice(0, reference.index).trim();
  return !namedObject || hasFirstSiteObject(namedObject);
}

/** Keep the brief even when the user adds instructions to "build it". */
export function isFirstBuildReference(text: string): boolean {
  const request = firstSiteRequest(text);
  return Boolean(request?.canReferToBuild && refersToDiscussedSite(request.target));
}

const FIRST_SITE_NOUN = new RegExp(
  String.raw`(?:^|\s)(?:[\p{L}\p{N}-]*(?:` +
    "webbplats(?:en)?|hemsida(?:n)?|sajt(?:en)?|sida(?:n)?|portal(?:en)?|butik(?:en)?|shop(?:pen)?|" +
    "blogg(?:en)?|spel(?:et)?|verktyg(?:et)?|system(?:et)?|galleri(?:et)?|forum(?:et)?|" +
    "kalender(?:n)?|kalkylator(?:n)?|plattform(?:en)?)|" +
    String.raw`(?:webb?|mobil|väder|[\p{L}]+s|[\p{L}\p{N}]+-)?app(?:en)?|` +
    "portfolio(?:n)?|dashboard(?:en)?|website|webpage|site|page|application|store|tool|game|blog|platform)$",
  "iu",
);

function hasFirstSiteObject(target: string): boolean {
  // The requested object is the phrase before its first qualifier. This
  // distinguishes a booking portal for a salon from a project plan for a site.
  const object = target.split(/[,.:;!?？\n]|\s+(?:för|åt|till|på|i|av|om|med|utan|som|enligt|från|över|nu|och|for|to|with|without|that|which|about|of|in|and|now)(?=\s|[,.!?？]|$)/iu, 1)[0].trim();
  return FIRST_SITE_NOUN.test(object);
}

/** Before there is a site, requests for drafts and changes to the idea stay in chat. */
function isFirstSiteOrder(text: string): boolean {
  const request = firstSiteRequest(text);
  if (!request) return false;
  return hasFirstSiteObject(request.target) || (request.canReferToBuild && refersToDiscussedSite(request.target));
}
/** Distinguish a polite order with a site object from a question about capability. */
export function isPoliteSiteChange(text: string): boolean {
  return POLITE_BUILD_REQUEST.test(text) && !REVIEW_TERMS.test(text) &&
    !isReadOnlyComposerRequest(text) && reviewClauseChange(text) === "positive";
}

/**
 * En artig begäran som börjar med ett ändringsverb: «Kan du lägga in den här
 * loggan i sidhuvudet?», «Skulle du kunna byta bilden?», «Can you use this as
 * the hero?». Smalare än `BUILD_TERMS` med flit: «Ska jag ändra loggan?» och
 * «Hur byter jag bilden?» är rådfrågor och matchar inte. «Skulle du byta …?»
 * utan «kunna» är oftast en åsiktsfråga och matchar inte heller.
 */
const POLITE_BUILD_REQUEST = new RegExp(
  String.raw`^[\s"'«»“”(]*(?:(?:hej|hejsan|hallå|halla|hi|hello)[\s!,.]+)?(?:(?:snälla|snalla|please)[\s,]+)?(?:(?:kan|vill)\s+(?:du|ni)\s+|skulle\s+(?:du|ni)\s+kunna\s+|(?:could|can|would|will)\s+you\s+)(?:(?:kunna|please|snälla|snalla|också|ocksa|även|aven)\s+)*` +
    uWord(
      [
        "lägga till", "lagga till", "lägga in", "lagga in", "lägga upp", "lagga upp", "lägga", "lagga",
        "sätta in", "satta in", "sätta", "satta", "byta ut", "byta", "ersätta", "ersatta",
        "ta bort", "flytta", "ändra", "uppdatera", "använda", "anvanda", "infoga",
        "göra om", "gora om", "göra", "gora", "fixa", "justera", "rätta", "ratta",
        "färga", "farga", "styla", "designa", "implementera", "skapa", "bygga",
        "centrera", "förstora", "forstora", "förminska", "forminska", "minska", "öka", "oka",
        "skriva om", "skriva", "korta", "förkorta", "forkorta", "radera", "dölja", "dolja",
        "gömma", "gomma", "anpassa", "matcha", "kopiera", "ladda upp",
        "add", "insert", "put", "use", "replace", "swap", "change", "update", "remove",
        "move", "make", "create", "build", "set", "fix", "adjust", "style", "design",
        "resize", "rewrite", "write", "hide", "delete", "match", "copy", "apply", "implement",
      ]
        .sort((a, b) => b.length - a.length)
        .map((verb) => verb.replace(/ /g, String.raw`\s+`))
        .join("|"),
    ),
  "iu",
);

/** «Kan du göra en bedömning av bilden?» är en fråga, inte en beställning. */
const REVIEW_ASSESSMENT_NOUN = "bedömning|bedomning|analys|granskning|genomgång|genomgang|utvärdering|utvardering|jämförelse|jamforelse|review|assessment|analysis";
const POLITE_REVIEW_OBJECT = uWordRegex(REVIEW_ASSESSMENT_NOUN, "iu");

/**
 * Bilagan följer bara byggmotorn. En frågeformad text med bilaga är därför en
 * beställning när den börjar med ett ändringsverb eller är en artig begäran
 * med ett ändringsverb; en ren fråga («Vad tycker du om bilden?») är det inte.
 * Ägarbeslut via orkestratorn 2026-11-11.
 */
export function isAttachmentBuildRequest(rawText: string): boolean {
  const text = normalize(rawText);
  if (isReadOnlyComposerRequest(text) || REVIEW_TERMS.test(text) || POLITE_REVIEW_OBJECT.test(text)) return false;
  if (isDirectComposerOrder(text.replace(/[?？]$/u, "")) || isPoliteSiteChange(text)) return true;
  const opener = POLITE_BUILD_REQUEST.exec(text);
  if (!opener || !/(?:använda|anvanda|use)$/iu.test(opener[0])) return false;
  const place = /\s+(?:som|as)\s+([^?？]+)[?？]?$/iu.exec(text);
  return Boolean(place && matchesAtStart(REVIEW_SITE_TARGET, place[1].trim()));
}

const ABSOLUTE_READ_ONLY = uWordRegex(
  "(?:ändra|andra) (?:inget|ingenting)|(?:gör|gor) (?:inget|ingenting|inga (?:ändringar|andringar))|only review|review only|do nothing|(?:do not|don't|don’t) (?:do anything|make any changes|change anything)",
  "iu",
);

const NEGATED_BUILD = uWordRegex(
  "(?:ändra|bygg|skapa|gör|gor) inte|(?:do not|don't|don’t) (?:change|build|modify|edit)",
  "iu",
);

const SCOPED_CHANGE_RESTRICTION = uWordRegex("(?:ändra|andra) (?:inget|ingenting) annat", "iu");
const DEFERRED_APPROVAL = uWordRegex(
  "(?:vänta|avvakta)(?: (?:tills|med|på godkännande|på (?:mitt|vårt) godkännande)|(?=[.!?]|$))|(?:wait|hold off)(?: (?:until|on|for (?:my|our) approval)|(?=[.!?]|$))",
  "iu",
);
const FUTURE_APPROVAL = uWordRegex(
  "(?:när|efter(?: att)?|om|(?:inte|aldrig) (?:innan|förrän)) (?:jag|vi) (?:väl )?(?:har |hunnit |fått )?godkän(?:ner|t|na)|" +
  "efter (?:mitt|vårt) godkännande|" +
  "(?:(?:jag|vi) (?:vill|behöver|måste)(?: få)?|låt (?:mig|oss)) godkänna(?: (?:det|den|ändringen|förslaget))? (?:först|innan)|" +
  "(?:after|once|when|not (?:before|until)) (?:i|we) (?:have )?approv(?:e|ed)|after (?:my|our) approval|" +
  "(?:i|we) (?:want|need) to approve(?: (?:it|the change))? (?:first|before)",
  "iu",
);
const CONDITIONAL_START_SIGNAL = uWordRegex(
  "(?:när|efter(?: att)?|om|(?:inte|aldrig) (?:innan|förrän)) (?:jag|vi) (?:väl )?(?:säger till|ger (?:dig |er )?klartecken)|" +
  "(?:after|once|when|if|not (?:before|until)) (?:i|we) (?:say so|tell you to|give (?:you )?the go[- ]ahead)|" +
  "if (?:i|we) (?:approve|have approved)",
  "giu",
);
const SITE_DISPLAY_CLAUSE = uWordRegex(
  "som (?:(?:ska|kan) )?(?:visas|visar)|(?:that|which) (?:(?:will|should|can) )?(?:shows?|displays?|appears?|is shown|is displayed)",
  "iu",
);

function withoutScopedRestriction(text: string): string {
  return text.replace(new RegExp(SCOPED_CHANGE_RESTRICTION.source, "giu"), "");
}

/** A new bounded order may run, but it must stop an older autonomous chain. */
export function hasScopedComposerChangeRestriction(rawText: string): boolean {
  const text = normalize(rawText);
  if (!SCOPED_CHANGE_RESTRICTION.test(text)) return false;
  return withoutScopedRestriction(text).split(/[,;.]|\s+(?:men|utan|but|instead|och)\s+/iu).some((part) => {
    const clause = part.trim();
    return matchesAtStart(BUILD_OPENERS, clause) && !/[?？]/u.test(clause) &&
      !NEGATED_BUILD.test(clause) && !ABSOLUTE_READ_ONLY.test(clause);
  });
}

/** Explicit no-change requests must be recognized before their build verbs. */
export function isReadOnlyComposerRequest(rawText: string): boolean {
  if (registryAdviceKind(rawText)) return true;
  if (isExplicitOpenClawWebSearch(rawText) || requestedSourcePageUrl(rawText)) return true;
  const outsideQuotes = rawText
    .replace(/"[^"]*"|“[^”]*”|”[^”]*”|«[^»]*»|‘[^’]*’|(?<!\p{L})'[^']*'/gu, "")
    .replace(/^(?:jag sa|i said) [\p{L}-]+,\s*(?:inte|not) [\p{L}-]+\b/iu, "")
    .replace(/\b(?:t\.ex|e\.g)\.\s*/giu, "exempelvis ");
  if (parseStopDirective(outsideQuotes)) return true;
  const approvalText = normalize(outsideQuotes);
  if (FUTURE_APPROVAL.test(approvalText)) return true;
  // An attached condition can describe the requested UI. An independent request
  // to approve the change always takes precedence, including inside parentheses.
  for (const match of approvalText.matchAll(CONDITIONAL_START_SIGNAL)) {
    const precedingClause = approvalText.slice(0, match.index).split(/[(),;:.!?–—]|\s+(?:men|och|but|and)\s+/iu).at(-1) ?? "";
    if (!SITE_DISPLAY_CLAUSE.test(precedingClause)) return true;
  }
  if (DEFERRED_APPROVAL.test(outsideQuotes) &&
      outsideQuotes.split(DIRECT_ORDER_SEPARATORS).some((part) =>
        part.split(REVIEW_CLAUSE_SEPARATORS).some((clause) => matchesAtStart(DEFERRED_APPROVAL, clause.trim())))) {
    return true;
  }
  const normalized = normalize(rawText);
  const text = hasScopedComposerChangeRestriction(normalized)
    ? withoutScopedRestriction(normalized) : normalized;
  if (ABSOLUTE_READ_ONLY.test(text)) return true;
  if (!NEGATED_BUILD.test(text)) return false;

  // A scoped prohibition can accompany a complete positive instruction:
  // «Ändra inte färgerna men byt rubriken till Välkommen».
  const hasReview = REVIEW_TERMS.test(text);
  const clauses = text.split(/[,;]|\s+(?:men|utan|but|instead)\s+/iu)
    .flatMap(clause => hasReview ? clause.split(REVIEW_DETAIL_SEPARATORS) : [clause]);
  return !clauses.some(
    (clause) => !NEGATED_BUILD.test(clause) && (
      // En blandad granskning kan också beställa textändringar som inte
      // ingår i byggmotorns öppningar. Absoluta förbud hanteras ovan.
      hasReview ? reviewClauseChange(clause) === "positive" : matchesAtStart(BUILD_OPENERS, clause.trim())
    ),
  );
}

const PROPOSAL_REFERENCE = uWordRegex(
  "(?:(?:gör|gor|genomför|genomfor|implementera|utför|utfor|ta) (?:punkt(?:en)?|förslag(?:et)?|forslag(?:et)?|alternativ(?:et)?) (?:nummer )?(?:[0-9]+|ett|en|två|tva|tre|fyra|fem|sex|sju|åtta|atta|nio|tio)(?: (?:i|från|fran) (?:ditt|det) (?:förslag|forslag))?|(?:gör|gor|bygg|implementera) enligt (?:ditt|det|dina) (?:förslag|forslag)|(?:apply|implement|do) (?:your (?:suggestion|proposal)|(?:suggestion|proposal|item|point) [0-9]+))",
  "iu",
);

const DEPENDENT_BUILD_OBJECT = uWordRegex(
  "det|den|detta|denna|dessa|dem|så|samma|ditt|dina|förslag(?:et)?|forslag(?:et)?|råd(?:et)?|radet|ovanstående|ovan|tidigare|något|någonting|allt|allting|på|som|likadant|it|this|that|these|those|them|so|same|your|suggestion|proposal|something|anything|everything|as|like|according|till|to",
  "iu",
);
const CONTEXTUAL_BUILD_REFERENCE = uWordRegex(
  "enligt|utifrån|utifran|som (?:du|vi)|(?:du|vi) (?:föreslog|foreslog|sa)|according to|as (?:discussed|suggested|above)|based on (?:your|the) (?:suggestion|proposal)",
  "iu",
);

function matchProposalReference(rawText: string): { text: string; match: RegExpExecArray } | null {
  const text = normalize(rawText).replace(/^(?:snälla|please)\s+/iu, "");
  const match = PROPOSAL_REFERENCE.exec(text);
  return match && matchesAtStart(PROPOSAL_REFERENCE, text) ? { text, match } : null;
}

/** A short acceptance refers to what was just discussed in this conversation. */
export function isImplicitProposalAcceptance(rawText: string): boolean {
  return /^(?:ja[\s,]+|yes[\s,]+)?(?:fixa (?:den|det)|rätta (?:den|det)|gör (?:det|så)|genomför (?:det|förslaget)|fix (?:it|that)|do (?:it|that))[\s.!]*$/iu.test(normalize(rawText));
}

/** A bare yes must be tied to the latest concrete proposal before it can act. */
export function isBareProposalConfirmation(rawText: string): boolean {
  return /^(?:ja|yes)(?:[\s,]+(?:gärna|tack|please))?[\s.!]*$/iu.test(normalize(rawText));
}

/** Only this narrow grammar may resolve exactly one recommendation. */
export function isSingleAgentProposalReference(rawText: string): boolean {
  const result = matchProposalReference(rawText);
  if (!result) return false;
  const { text, match } = result;
  return /^[\s,.!?。！？]*(?:tack|please)?[\s.!?。！？]*$/iu.test(
    text.slice(match.index + match[0].length),
  );
}

/** Recognize reference intent before build verbs, including ambiguous/multiple points. */
export function isAgentProposalReference(rawText: string): boolean {
  if (isImplicitProposalAcceptance(rawText)) return true;
  const result = matchProposalReference(rawText);
  if (!result) return false;
  const { text, match } = result;
  const suffix = text.slice(match.index + match[0].length).trim();
  // A colon can supply a complete independent instruction. Additional clauses
  // after an unresolved reference still need its source, even if a later clause
  // happens to contain another build verb.
  const independent = suffix.startsWith(":") ? suffix.slice(1).trim() : "";
  const opener = BUILD_OPENERS.exec(independent);
  const object = opener ? independent.slice(opener.index + opener[0].length).trim() : "";
  if (object && matchesAtStart(BUILD_OPENERS, independent) &&
    !matchesAtStart(DEPENDENT_BUILD_OBJECT, object) && !CONTEXTUAL_BUILD_REFERENCE.test(independent) &&
    !matchProposalReference(independent) && !isReadOnlyComposerRequest(independent) &&
    !/[?？]/u.test(independent)) return false;
  return true;
}

/**
 * Klassa texten i sig — utan hänsyn till läge, bilagor eller om chatten finns.
 * Exporterad för tester och för komposerns live-hint.
 */
export function classifyComposerIntent(rawText: string): ComposerIntent {
  const text = normalize(rawText);
  if (!text) return "unsure";
  if (isReadOnlyComposerRequest(text) || isAgentProposalReference(text)) return "agent";
  if (parseArmingDirective(text) || parseStopDirective(text, "leading")) return "agent";

  const lower = text.toLowerCase();
  if (isSocialMessage(text)) return "agent";
  const endsWithQuestion = /[?？]\s*$/u.test(text);
  const opensWithQuestion = QUESTION_OPENERS.test(lower) && matchesAtStart(QUESTION_OPENERS, lower);
  const opensWithBuild = matchesAtStart(BUILD_OPENERS, lower);
  const hasReview = REVIEW_TERMS.test(lower);
  const hasBuildTerm = BUILD_TERMS.test(lower);

  // En uttrycklig instruktion som BÖRJAR med ett ändringsverb vinner — «Byt
  // rubriken, vad tycker du?» är fortfarande ett uppdrag. Undantag: en
  // granskning som börjar med «Kolla …» fångas av REVIEW_TERMS nedan eftersom
  // «kolla» inte är ett byggverb.
  if (opensWithBuild && !endsWithQuestion) return "build";
  if (endsWithQuestion || opensWithQuestion || hasReview) return "agent";
  if (opensWithBuild || hasBuildTerm) return "build";
  return "unsure";
}

function matchesAtStart(regex: RegExp, lower: string): boolean {
  const match = regex.exec(lower);
  if (!match) return false;
  // Tillåt inledande skiljetecken/citat men inget ord före träffen.
  const prefix = lower.slice(0, match.index);
  return !/[\p{L}\p{N}]/u.test(prefix);
}

/** Texten öppnar med ett frågeord eller en samtalsöppning («Vad tycker du …»). */
export function opensWithQuestionWord(rawText: string): boolean {
  const lower = normalize(rawText).toLowerCase();
  return QUESTION_OPENERS.test(lower) && matchesAtStart(QUESTION_OPENERS, lower);
}

const REVIEW_SITE = String.raw`(?:(?:min|vår|den)\s+)?(?:sajt(?:en)?|sida(?:n)?|webbplats(?:en)?|förhandsvisning(?:en)?)`;
const SITE_REVIEW_OPENER = new RegExp(
  String.raw`^(?:(?:kan du|vänligen)\s+)?(?:hur ser\s+${REVIEW_SITE}\s+ut|` +
    String.raw`(?:granska|bedöm|titta på)\s+(?:utseendet|designen|layouten)\s+(?:på|för)\s+${REVIEW_SITE})` +
    String.raw`(?:\s+(?:just nu|nu|idag))?(?=[^\S\r\n]*(?:[?!.:\r\n]|$))`,
  "iu",
);
// Bilagebyggens öppningar är avsiktligt smala. En blandad granskning måste
// även känna igen skrivinstruktioner som «skriv om» och «korta ner».
const SITE_REVIEW_CHANGE = uWordRegex(
  BUILD_OPENERS.source + "|byt(?:a)?(?: ut)?|sätt(?:a)?|satt(?:a)?|ändra|uppdatera|justera|flytta|ersätt(?:a)?|ersatt(?:a)?|" +
    "lägg(?:a)? (?:till|in)|lagg(?:a)? (?:till|in)|ta bort|bygg(?:a)?|skapa|gör(?:a)?(?: om)?|gor(?:a)?(?: om)?|" +
    "fixa|rätta|ratta|infoga|implementera|centrera|förstora|forstora|förminska|forminska|" +
    "skriv(?:a)? om|korta(?: ner)?|förkorta|forkorta|minska|öka|oka|radera|dölj(?:a)?|dolj(?:a)?|göm(?:ma)?|gom(?:ma)?|" +
    "add|insert|remove|delete|change|update|replace|move|make|create|build|fix|adjust|style|design|resize|rewrite|shorten|hide|redesign|rename",
  "iu",
);
const REVIEW_ACTION_NEGATION = uWordRegex("inte|ej|aldrig|ingen|inget|inga|not|never|no", "iu");
// Relativsatser och den beställda måltexten beskriver objektet, inte ett
// nekande av handlingen: «bilden som inte laddas», «rubriken till Inte idag».
const REVIEW_OBJECT_DETAIL = uWordRegex("som|vilken|vilket|vilka|så att|so that|that|which|till|to|with", "iu");
const REVIEW_REPORT_OBJECT = uWordRegex(
  String.raw`(?:(?:en|ett|den|det|de|din|ditt|dina|min|mitt|mina|the|a|an|your|my)\s+(?:[\p{L}-]+\s+){0,3})?` +
    String.raw`(?:(?:${REVIEW_ASSESSMENT_NOUN}|sammanfattning|beskrivning|redogörelse|rapport|svar|observation|översikt|punktuppställning|sammanställning|genomlysning|rekommendation|utredning|prioritering|motivering|(?:projekt)?plan|utkast|prompt|råd)(?:en|et|ar(?:na)?|er(?:na)?)?|[\p{L}-]*list(?:a|an|or(?:na)?)|summary|description|report|answer|(?:project )?plan|draft|advice)`,
  "iu",
);
const CHAT_PROSE_OBJECT = uWordRegex(
  "(?:en|a|an) (?:[\\p{L}-]+ ){0,3}(?:text|artikel|article)(?= (?:om|för|till|about|for) |[.!?]|$)",
  "iu",
);
const REVIEW_REWRITE_VERB = uWordRegex("(?:skriv(?:a)? om|rewrite)$", "iu");
// En nominalfras: bestämning/genitiv + textobjekt i singular eller plural.
// Fria mellanord skulle också släppa igenom rapporter som «dina observationer
// kring sidans rubrik». Ett pronomen måste stå självt eller följas av måltext.
const REVIEW_REWRITE_TARGET = uWordRegex(
  String.raw`(?:(?:hela|alla|den|det|de|min|mitt|mina|din|ditt|dina|vår|vårt|våra|the|my|our|your|[\p{L}-]+s)\s+){0,2}` +
    "(?:(?:under)?rubrik(?:en|er(?:na)?)?|(?:knapp|länk|bröd|bild)?text(?:en|er(?:na)?)?|" +
    "ingress(?:en|er(?:na)?)?|styck(?:e|et|en(?:a)?)|(?:sid)?titel(?:n)?|(?:sid)?titlar(?:na)?|titles?|headlines?|copy|paragraphs?)|" +
    String.raw`(?:den|det|detta|dem|dessa|it|this|that|them)(?=\s*(?:[.!?]|$)|\s+(?:till|to|in)\s+)`,
  "iu",
);
// «Gör/skapa» kan även beställa en rapport. Okända rapportobjekt förblir
// läsande; dessa generella verb behöver ett uttryckligt sajtobjekt.
const REVIEW_GENERIC_CHANGE = uWordRegex("(?:gör(?:a)?|gor(?:a)?|skapa|make|create)$", "iu");
// Ett explicit pronomen + ett avslutat predikativ beställer ett nytt utseende.
// Ett efterföljande substantiv («den större sammanfattningen») hör i stället
// till en nominalfras. Rapportobjekt spärras separat nedan, även i bestämd form.
const REVIEW_REFERENCE_APPEARANCE = uWordRegex(
  String.raw`(?:den|det|dem|denna|detta|dessa|it|this|that|them)\s+(?:(?:lite|mycket|något|betydligt|ännu|slightly|much|even)\s+)*(?:(?:mer|mindre|more|less)\s+)?[\p{L}-]+(?=\s*(?:[.!?]|$)|\s+(?:på|i|än|för|så|on|in|than|for|so)\s+)`,
  "iu",
);
const REVIEW_SITE_TARGET = uWordRegex(
  REVIEW_REWRITE_TARGET.source + "|" + REVIEW_REFERENCE_APPEARANCE.source + "|" +
    String.raw`(?:(?:en|ett|a|an|den|det|de|min|mitt|mina|din|ditt|dina|vår|vårt|våra|ny|nytt|nya|the|my|our|your|[\p{L}-]+s)\s+){0,3}` +
    "(?:(?:knapp|sektion)(?:en|ar(?:na)?)?|bild(?:en|er(?:na)?)?|logg(?:a|an|or(?:na)?)|logos?|" +
    "bakgrund(?:en|er(?:na)?)?|färg(?:en|er(?:na)?)?|storlek(?:en)?|layout(?:en)?|design(?:en)?|" +
    "sida(?:n|or(?:na)?)?|sajt(?:en|er(?:na)?)?|(?:kontakt)?formulär(?:et|en(?:a)?)?|meny(?:n|er(?:na)?)?|hero|header|footer)",
  "iu",
);
const REVIEW_REPORT_REFERENCE = uWordRegex("(?:det|den|what) (?:du|ni|you) (?:ser|läser|see|read)", "iu");
// Meningsgränserna behövs även när en ändringsorder följer ett nekande.
const REVIEW_DETAIL_SEPARATORS = /(?<=[?!.])\s+|[\r\n]+/u;
const REVIEW_CLAUSE_SEPARATORS = /[:,;]|\s+(?:och|samt|men|utan|istället|istallet|sedan|sen|därefter|and|then|also|but|instead)\s+/iu;
const DIRECT_ORDER_SEPARATORS = /(?<=[?!.])\s+|[\r\n]+|\s+[–—]\s+/u;
const POLITE_REVIEW_PREFIX = /^(?:(?:kan|vill) (?:du|ni)|(?:can|could|would) you)\s+/iu;

function reviewClauseChange(clause: string): "positive" | "read" | undefined {
  const request = normalize(clause).replace(/^(?:(?:snälla|vänligen|please)\s*,?\s*|(?:också|även|ocksa|aven)\s+)*/iu, "");
  if (/^(?:(?:do not|don't|don’t|never|inte|ej|aldrig)\s+|(?:(?:kan|vill)\s+(?:du|ni)|skulle\s+(?:du|ni)\s+kunna|(?:can|could|would|will)\s+you)\s+(?:inte|ej|aldrig|not|never)\s+)/iu.test(request)) {
    return "read";
  }
  const action = SITE_REVIEW_CHANGE.exec(request);
  const polite = POLITE_BUILD_REQUEST.exec(request);
  const politeAction = polite ? SITE_REVIEW_CHANGE.exec(polite[0]) : null;
  const hasPoliteChange = polite && politeAction && politeAction.index + politeAction[0].length === polite[0].length;
  const opener = action && matchesAtStart(SITE_REVIEW_CHANGE, request)
    ? action : hasPoliteChange ? polite : null;
  if (!opener) return undefined;
  const object = request.slice(opener.index + opener[0].length).trim();
  // «Skriv om dina observationer» kan be om en rapport. En omskrivning
  // behöver ett uttryckligt textobjekt eller en referens till det granskade.
  if (REVIEW_REWRITE_VERB.test(opener[0]) && !matchesAtStart(REVIEW_REWRITE_TARGET, object)) return "read";
  if (REVIEW_GENERIC_CHANGE.test(opener[0]) &&
      (matchesAtStart(CHAT_PROSE_OBJECT, object) || !matchesAtStart(REVIEW_SITE_TARGET, object))) return "read";
  // «Gör en bedömning» skriver ett svar; «gör rubriken större efter din
  // bedömning» beställer däremot en sajtändring.
  // Nekandet behöver inte följa direkt på verbet («korta absolut inte»),
  // men dess scope slutar före objektets relativsats eller ersättningstext.
  return !object || REVIEW_ACTION_NEGATION.test(object.split(REVIEW_OBJECT_DETAIL)[0]) ||
    matchesAtStart(REVIEW_REPORT_OBJECT, object) || opensWithQuestionWord(object) ||
    matchesAtStart(REVIEW_REPORT_REFERENCE, object)
    ? "read" : "positive";
}

/** A numbered observation or a recommendation to wait cannot become a site edit. */
export function isActionableSiteProposal(instruction: string): boolean {
  const text = instruction.trim().replace(/^[*_]+/u, "");
  return !isReadOnlyComposerRequest(text) && reviewClauseChange(text) === "positive";
}

export function isExplicitOpenClawSiteReview(rawText: string): boolean {
  const text = rawText.trim();
  const opener = SITE_REVIEW_OPENER.exec(text);
  if (!opener) return false;

  // Bildfrågan kan precisera vad som ska granskas. Ett blandat uppdrag
  // behåller sin ordinarie väg eftersom läsvägen inte kan utföra ändringar.
  const details = text.slice(opener[0].length).trim().replace(/^[:?!.]+\s*/u, "");
  return details.split(REVIEW_DETAIL_SEPARATORS).every((part) => {
    const detail = part.trim();
    if (!detail) return true;
    const changes = detail.split(REVIEW_CLAUSE_SEPARATORS).map((part) => {
      const clause = part.trim();
      if (isReadOnlyComposerRequest(clause)) return "read";
      if (parseArmingDirective(clause)) return "positive";
      return reviewClauseChange(clause);
    });
    // En uttrycklig granskning förblir läsande tills en positiv ändringsorder
    // faktiskt känns igen. Okänd rapporttext får inte skapa medgivande.
    return !changes.includes("positive");
  });
}

function isDirectComposerOrder(text: string): boolean {
  const opener = BUILD_OPENERS.exec(text);
  if (!opener || !matchesAtStart(BUILD_OPENERS, text) || /[?？]\s*$/u.test(text)) return false;
  const object = text.slice(opener.index + opener[0].length).trim();
  return Boolean(object) && !matchesAtStart(REVIEW_REPORT_OBJECT, object) &&
    !(REVIEW_GENERIC_CHANGE.test(opener[0]) && matchesAtStart(CHAT_PROSE_OBJECT, object)) &&
    !REVIEW_ACTION_NEGATION.test(object.split(REVIEW_OBJECT_DETAIL)[0]);
}

/** A follow-up mandate needs an order, even when it mentions a review. */
export function isExplicitArmedFollowupOrder(text: string): boolean {
  return parseArmingDirective(text)?.mode === "followups" &&
    /^(?:gör|gora|kör|kor|skapa|starta|påbörja|utför|generera|do|run|create|start|launch)(?:\s|$)/iu.test(text.trim());
}

/** Only positive orders or a resolved site-edit proposal confer consent in Auto. */
export function composerAllowsAgentBuild(input: { mode: ComposerMode; text: string; proposalInstruction?: string }): boolean {
  const text = input.text.trim();
  if (input.mode === "agent" || !text || isSocialMessage(text)) return false;
  if (isReadOnlyComposerRequest(text) || isExplicitOpenClawSiteReview(text)) {
    return false;
  }
  if (isAgentProposalReference(text) || isBareProposalConfirmation(text)) {
    return Boolean(input.proposalInstruction && isActionableSiteProposal(input.proposalInstruction));
  }
  // The reference parser recognizes a fully specified command after a colon
  // as its own order, even when the referenced proposal is unavailable.
  if (matchProposalReference(text)) return true;
  if (isExplicitArmedFollowupOrder(text)) return true;
  if (isPoliteSiteChange(text) || hasRegistrySiteOrder(text)) return true;
  const requestedObject = /^(?:jag vill ha|kan vi få|i['’]d like)\s+(.+)$/iu.exec(text)?.[1];
  if (requestedObject && !REVIEW_TERMS.test(text) &&
      !matchesAtStart(REVIEW_REPORT_OBJECT, requestedObject) && REVIEW_SITE_TARGET.test(requestedObject)) return true;

  // An imperative can stand on its own alongside a question or review.
  return text.split(DIRECT_ORDER_SEPARATORS).some((part) => {
    const request = part.trim();
    if (isPoliteSiteChange(request)) return true;
    if (!/[?？]\s*$/u.test(request) &&
        (reviewClauseChange(request) === "positive" || isDirectComposerOrder(request))) return true;
    const startsReview = matchesAtStart(REVIEW_TERMS, request.replace(POLITE_REVIEW_PREFIX, ""));
    const [opening, ...following] = request.split(REVIEW_CLAUSE_SEPARATORS);
    if (!startsReview && reviewClauseChange(opening) !== "read") return false;
    return following.some((clause) => reviewClauseChange(clause) === "positive");
  });
}

/** Short selections and confirmations can answer a pending builder question. */
function isBuilderChoiceReply(text: string): boolean {
  return /^(?:(?:ja|nej|yes|no|ok(?:ej|ay)?)(?:[\s,.]+(?:gärna|tack|please|thanks|avsluta(?: det)?))?|(?:alternativ(?:et)?|option)\s+[\p{L}\p{N}-]+|[a-d1-9])[.!\s]*$/iu.test(text.trim());
}

/** An explicit new conversation is not a free-text answer to the builder. */
const DISCUSSION_OPENERS = uWordRegex(
  "(?:jag|vi) (?:funderar|tänker|kanske)|(?:kan|skulle|vill) (?:du|vi)|hjälp mig|" +
    "i(?: am|['’]m) (?:thinking|considering)|(?:can|could|would) (?:you|we)|help me",
  "iu",
);

export interface ResolveComposerRouteInput {
  mode: ComposerMode;
  hasCompetingProposal?: boolean;
  text: string;
  /** A saved project chat exists. */
  hasChat: boolean;
  /** Studio can answer ordinary text questions before the first project build. */
  welcomeConversation?: boolean;
  /** The user and agent are already discussing a site which has no build yet. */
  welcomeHasTurns?: boolean;
  /** Filer, Figma-länk eller inspect-punkter vid detta utskick. */
  hasAttachments: boolean;
  /** Valda bilder och dokument som agentens läsväg stöder. */
  hasAgentReadableAttachments?: boolean;
  /** Sajtagentens yta är aktiverad och nåbar från den här buildern. */
  agentAvailable: boolean;
  /** En konfigurerad men ännu otillgänglig agent får inte ersättas med bygge. */
  agentConfigured?: boolean;
  /**
   * Agenten får starta byggen själv (`start_build` kräver armerad autonomi).
   * Utan det går oklar text till byggmotorn: en ändringsbegäran som hamnar
   * hos en agent som inte kan bygga blir bara ett extra klick för användaren.
   * Utelämnad → behandlas som sant.
   */
  agentCanBuild?: boolean;
  /** A reply belongs to the builder's pending question/plan until the user
   * explicitly selects Fråga. Short answers are not new agent requests. */
  builderAwaitingReply?: boolean;
}

/** Varför ett agentärende inte kan skickas. Styr texten användaren ser. */
export type ComposerBlockReason =
  | "no-chat"
  | "agent-not-configured"
  | "agent-unavailable"
  | "attachments"
  | "agent-message-too-long";

export interface ComposerDecision {
  route: ComposerRoute;
  /** Satt när `route === "blocked"`. */
  blockReason?: ComposerBlockReason;
  /** Bygget svarar på byggmotorns egen motfråga eller plan. */
  answersBuilder?: boolean;
  clarifyBuilderOrProposal?: boolean;
}

function agentBlockReason(input: ResolveComposerRouteInput): ComposerBlockReason {
  if (!input.hasChat && !input.welcomeConversation) return "no-chat";
  if (!input.agentAvailable) return input.agentConfigured ? "agent-unavailable" : "agent-not-configured";
  return "attachments";
}

/**
 * Slutgiltigt beslut för ett utskick, med skäl. Komposerns etikett vid Skicka
 * och blockeringstexten läser samma beslut som själva utskicket.
 */
export function resolveComposerDecision(input: ResolveComposerRouteInput): ComposerDecision {
  const agentMessageTooLong = input.text.trim().length > OPENCLAW_CHAT_MAX_CONTENT_CHARS;
  const agentReachable = input.agentAvailable && (input.hasChat || (input.welcomeConversation && !input.hasAttachments)) &&
    (!input.hasAttachments || input.hasAgentReadableAttachments === true);
  const toAgent = (): ComposerDecision => {
    if (!agentReachable) return { route: "blocked", blockReason: agentBlockReason(input) };
    return agentMessageTooLong
      ? { route: "blocked", blockReason: "agent-message-too-long" }
      : { route: "agent" };
  };
  // Byggmotorn väntar på svar (motfråga eller plan). Ett kort «ja, gör det»
  // svarar då på den. Förut lästes det som en hänvisning till ett
  // agentförslag: ingen fick meddelandet, eller så kördes ett äldre förslag.
  // Fråga-läget och uttryckliga hänvisningar («gör punkt två») går som förut
  // till agenten.
  if (input.mode !== "agent" && input.builderAwaitingReply &&
      (isImplicitProposalAcceptance(input.text) || isBuilderChoiceReply(input.text))) {
    if (input.mode === "auto" && input.hasCompetingProposal) return { route: "agent", clarifyBuilderOrProposal: true };
    return { route: "build", answersBuilder: true };
  }
  if (
    input.mode === "agent" ||
    (input.mode === "auto" && Boolean(parseArmingDirective(input.text) || parseStopDirective(input.text, "leading"))) ||
    isReadOnlyComposerRequest(input.text) ||
    isAgentProposalReference(input.text)
  ) {
    return toAgent();
  }
  if (input.mode === "build") return { route: "build", ...(input.builderAwaitingReply && { answersBuilder: true }) };
  const explicitOrder = composerAllowsAgentBuild({ mode: "auto", text: input.text });
  const attachmentOrder = input.hasAttachments && isAttachmentBuildRequest(input.text);
  if (input.builderAwaitingReply && (input.hasAttachments ? attachmentOrder : explicitOrder)) {
    return { route: "build", answersBuilder: true };
  }
  // The pending question supplies the context for names, colours and other
  // free-text answers. Explicit questions, reviews, mandates and proposal
  // references keep their existing routes; attachments remain opt-in orders.
  if (input.hasChat && input.builderAwaitingReply && !input.hasAttachments &&
      input.text.trim() && classifyComposerIntent(input.text) === "unsure" &&
      !matchesAtStart(DISCUSSION_OPENERS, normalize(input.text))) {
    return { route: "build", answersBuilder: true };
  }
  // Studio can discuss an idea before the first build. A request for a specific
  // site still creates it directly, including when phrased as a polite question.
  if (!input.hasChat) {
    if (input.welcomeConversation) {
      const text = input.text.trim();
      if (isFirstSiteOrder(text) ||
          (/^(?:en|ett|a|an)\s/iu.test(text) && !/[?？]/u.test(text) && hasFirstSiteObject(text))) return { route: "build" };
      return toAgent();
    }
    return { route: "build" };
  }
  if (input.hasAttachments) return attachmentOrder ? { route: "build" } : toAgent();
  if (explicitOrder && (classifyComposerIntent(input.text) === "build" || !agentReachable ||
      input.agentCanBuild === false || agentMessageTooLong)) {
    // Auto lets the armed orchestrator choose a quick edit or a full build.
    // Attachments stay on the builder path until every edit input can be
    // carried through the agent's action handoff.
    return agentReachable && input.agentCanBuild === true && !input.hasAttachments && !agentMessageTooLong
      ? { route: "agent" }
      : { route: "build" };
  }
  return toAgent();
}

/** Slutgiltigt val för ett utskick från komposern. */
export function resolveComposerRoute(input: ResolveComposerRouteInput): ComposerRoute {
  return resolveComposerDecision(input).route;
}

export type ComposerRouteTone = "neutral" | "agent" | "build" | "blocked";

export interface ComposerRouteDescription {
  tone: ComposerRouteTone;
  /** Kort etikett intill Skicka. */
  label: string;
  /** En mening om vad som händer, eller vad användaren kan göra. */
  hint: string;
}

const BLOCKED_DESCRIPTIONS: Record<ComposerBlockReason, { label: string; hint: string }> = {
  "agent-message-too-long": {
    label: "Alina tar emot högst 8 000 tecken",
    hint: "Alina tar emot högst 8 000 tecken. Korta texten eller välj Bygg om du vill ändra sajten.",
  },
  "no-chat": {
    label: "Fråga – går först när sajten finns",
    hint: "Alina kan svara efter första bygget. Beskriv först vad du vill bygga.",
  },
  "agent-not-configured": {
    label: "Fråga – Alina finns inte här",
    hint: "Frågor kan inte besvaras i den här miljön. Välj Bygg om texten är en ändring.",
  },
  "agent-unavailable": {
    label: "Fråga – Alina svarar inte just nu",
    hint: "Försök igen om en stund, eller välj Bygg om texten är en ändring.",
  },
  attachments: {
    label: "Fråga – kan inte skickas med bilaga",
    hint: "Alina kan inte ta emot bilaga. Ta bort bilagan för att fråga, eller välj Bygg för att använda den i en ändring.",
  },
};

/** Det som hindrar en fråga: en uppladdad fil, en Figma-länk eller markerade punkter. */
export type ComposerAttachmentKind = "file" | "figma" | "inspect";

const ATTACHMENT_WORDS: Record<ComposerAttachmentKind | "mixed", { noun: string; definite: string; pronoun: string }> = {
  file: { noun: "bilaga", definite: "bilagan", pronoun: "den" },
  figma: { noun: "Figma-länk", definite: "Figma-länken", pronoun: "den" },
  inspect: { noun: "markerade punkter", definite: "punkterna", pronoun: "dem" },
  mixed: { noun: "bilagor", definite: "bilagorna", pronoun: "dem" },
};

function describeAttachmentBlock(kinds: ReadonlyArray<ComposerAttachmentKind> | undefined) {
  const unique = Array.from(new Set(kinds ?? []));
  const words = ATTACHMENT_WORDS[unique.length > 1 ? "mixed" : (unique[0] ?? "file")];
  return {
    label: `Fråga – kan inte skickas med ${words.noun}`,
    hint: `Alina kan inte ta emot ${words.noun}. Ta bort ${words.definite} för att fråga, eller välj Bygg för att använda ${words.pronoun} i en ändring.`,
  };
}

/**
 * Text för komposern: vad nästa klick på Skicka gör. Läser samma beslut som
 * utskicket, så etiketten kan inte säga något annat än det som händer.
 */
export function describeComposerDecision(
  decision: ComposerDecision,
  context: {
    mode: ComposerMode;
    hasChat: boolean;
    /** Ett bygge pågår; byggvägen väntar tills det är klart. */
    builderLocked?: boolean;
    canQueue?: boolean;
    /** Ingen text och inga bilagor ännu. */
    emptyDraft?: boolean;
    /** Vad som ligger med, så att blockeringen kan säga det (V-riggen 2026-11-11). */
    attachmentKinds?: ReadonlyArray<ComposerAttachmentKind>;
    /**
     * Turen bär Sajtagentens handlingsmedgivande och chatten har en
     * redigeringsbefogenhet: agenten kan då starta ett bygge eller göra en
     * snabbändring direkt (`agent-action-consent.ts`). Etiketten får i så fall
     * inte lova «ändrar inget». Utelämnad → behandlas som falskt.
     */
    agentCanAct?: boolean;
  },
): ComposerRouteDescription {
  if (decision.route === "blocked") {
    const reason = decision.blockReason ?? "agent-unavailable";
    const blocked =
      reason === "attachments"
        ? describeAttachmentBlock(context.attachmentKinds)
        : BLOCKED_DESCRIPTIONS[reason];
    if (context.mode === "build" && reason !== "agent-message-too-long") {
      return {
        tone: "blocked",
        label: blocked.label,
        hint: "Texten ber om svar utan ändring och kan bara gå till Alina.",
      };
    }
    return { tone: "blocked", label: blocked.label, hint: blocked.hint };
  }
  if (context.emptyDraft && context.mode === "auto" && context.hasChat) {
    return {
      tone: "neutral",
      label: "Auto – frågor besvaras, ändringar byggs",
      hint: "Frågor besvaras av Alina. Ber du om en ändring skapas en ny version.",
    };
  }
  if (decision.route === "agent" && context.agentCanAct && context.mode !== "agent") {
    // Samma beslut som kortet läser: texten når agenten, som får agera direkt.
    return {
      tone: "agent",
      label: "Till Alina – kan ändra sajten",
      hint: "Alina svarar. Ber du om en ändring gör hon ändringen direkt, och den kan skapa en ny version.",
    };
  }
  if (decision.route === "agent") {
    return {
      tone: "agent",
      label: "Fråga – ändrar inget",
      hint: "Alina svarar. Sajten ändras inte.",
    };
  }
  if (!context.hasChat) {
    return {
      tone: "build",
      label: "Första bygget – skapar din sajt",
      hint: "Byggmotorn bygger den första versionen av sajten.",
    };
  }
  if (context.builderLocked) {
    if (context.canQueue) return {
      tone: "build",
      label: "Ändring – läggs i kö",
      hint: "Ändringen byggs när en ny version är klar. Du kan fortsätta ställa frågor här.",
    };
    return {
      tone: "build",
      label: "Ändring – väntar på pågående bygge",
      hint: "Ett bygge pågår. Ändringen kan skickas när det är klart.",
    };
  }
  if (decision.answersBuilder) {
    return {
      tone: "build",
      label: "Svar till bygget – fortsätter det",
      hint: "Svaret går till byggmotorn, som fortsätter och kan spara en ny version.",
    };
  }
  return {
    tone: "build",
    label: "Ändring – skapar en ny version",
    hint: "Byggmotorn ändrar sajten och sparar en ny version.",
  };
}
