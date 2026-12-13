/**
 * H23: Alinas modellval per tur i chatten (ägarbeslut 2026-12-07).
 *
 * Starka modellen väljs för turer som sannolikt ändrar sajten eller kräver en
 * djup genomgång: bygge, reparation, snabbändring, buggjakt, uttrycklig
 * granskning, bilaga eller kod att analysera. Dit hör också mandatets egna
 * väckningar under armerad autonomi: svaret på dem skickas av sig självt. Och
 * ett ändringsönskemål som inte är en order: svaret är ett förslag som kunden
 * kör med kortets knapp som det skrevs (`isOpenClawSiteChangeWish`). Samma
 * sak gäller ett ja på frågan Alina själv ställde efter ett bygge
 * (`acceptsPostBuildSuggestion`, H29). Att
 * befogenheter är påslagna räcker inte längre; en enkel fråga eller småprat
 * från en ägare går till en lättare modell. Gäster får alltid den lätta
 * modellen (H04).
 *
 * Ren funktion utan nätverk. Den läser kundens senaste tur, inte Alinas egna
 * uppslag (`[Filinnehåll]`, `[Registerträffar]`): en läsrunda väljer modell
 * efter frågan den tjänar.
 */

import {
  composerAllowsAgentBuild,
  isExplicitOpenClawSiteReview,
  opensWithQuestionWord,
} from "@/lib/builder/composer-route";
import { uWordRegex } from "@/lib/utils/unicode-word-boundary";
import {
  classifyAgentMessage,
  isAgentLookupTurn,
  isArmedWakeTurn,
  POST_BUILD_DIGEST_PREFIX,
} from "./agent-message-kind";
import {
  decideOpenClawRoutingIntent,
  type OpenClawChatMessageLike,
  type OpenClawCodeContextMode,
} from "./chat-context-policy";
import {
  ALINA_INIT_ROUTE,
  OPENCLAW_GUEST_ROUTE,
  resolveAlinaVoiceRoute,
  resolveOpenClawModelRoute,
  type OpenClawModelRoute,
  type OpenClawTurnNeed,
} from "./model-routing";
import { parseOpenClawMessage } from "./text-field-actions";

/** Buggjakt med vardagsord som granskningstermerna inte fångar. */
const BUG_HUNT = uWordRegex(
  "(?:funkar|fungerar|funkade|fungerade|syns|visas|laddar|laddas|öppnas) inte|" +
    "kraschar|kraschade|trasig|trasigt|trasiga|går sönder|gick sönder|" +
    "broken|crash(?:es|ed)?|not working|does(?:n['’]t| not) work|error|exception|stack ?trace",
  "iu",
);

/**
 * Symtom på ett problem som {@link BUG_HUNT} och granskningstermerna inte
 * fångar: tom eller vit sida, något som inte gör något, saknas, misslyckas,
 * hänger sig, en HTTP-felkod, ett felnamn ur koden, en lagningsbön. Används
 * i dag bara av röstspåret ({@link isOpenClawProblemTurn}, ägarbeslut
 * 2026-12-12); att även textchattens spårval läser den är ett eget beslut.
 * Ord för ord från granskningens klassningsprov på #2220.
 */
const SYMPTOM = uWordRegex(
    "(?:är|blir|visas|syns)\\s+(?:\\p{L}+\\s+)?(?:helt\\s+|bara\\s+)?(?:tom|tomt|tomma|vit|vitt|blank|blankt)|" +
    "helt\\s+(?:tom|tomt|tomma|vit|vitt|blank|blankt)|" +
    "(?:gör|händer|hände|skickar|skickade|visar|svarar)\\s+(?:inte|inget|ingenting)|" +
    "saknas|saknades|försvunnit|försvann|" +
    "misslyckades|misslyckas|misslyckats|misslyckad|misslyckat|" +
    "hänger\\s+sig|hängde\\s+sig|hängt\\s+sig|" +
    "laga|lagar|fixa|fixar|" +
    "ser\\s+(?:\\p{L}+\\s+)?(?:konstig|konstigt|konstiga|knasig|knasigt|knasiga|fel)\\s+ut|" +
    "problem|problemet|problemen|" +
    "[45]\\d\\d|\\p{L}*error|\\p{L}*exception",
  "iu",
);

/**
 * Röstspåret (ägarbeslut 2026-12-12): en fråga om ett problem eller kod. Samma
 * granskningstermer och buggjaktsord som textchattens turtyp, plus
 * {@link SYMPTOM}. Ren funktion utan modellanrop.
 */
export function isOpenClawProblemTurn(rawText: string): boolean {
  const text = rawText.trim();
  if (!text) return false;
  return (
    decideOpenClawRoutingIntent({ messages: [{ role: "user", content: text }] }) === "review" ||
    BUG_HUNT.test(text) ||
    SYMPTOM.test(text) ||
    CODE_TO_ANALYZE.test(text)
  );
}

/**
 * Inklistrad kod: kodstaket, JSX/HTML-taggar eller typiska kodrader. Inte
 * `var`, som är ett vanligt svenskt ord ("Vad var priset = 200 kr?").
 */
const CODE_TO_ANALYZE =
  /```|<\/?[A-Za-z][\w.-]*(?:\s+[\w:-]+=|\s*\/?>)|\bclassName=|\bimport\s+[\w*{][^\n;]*\bfrom\s*["']|\bexport\s+(?:default\s+)?(?:async\s+)?(?:function|const|class)\b|\bfunction\s+\w+\s*\(|\b(?:const|let)\s+\w+\s*=/;

/**
 * Ett ändringsönskemål som inte är skrivet som en order (beslut via
 * orkestratorn 2026-12-07). Alina svarar då med ett förslag, och kunden kör
 * det med kortets knapp precis som det skrevs. Därför skriver den starka
 * modellen det när någon kan agera. Tre former, alla på hela ord:
 *
 * - ett önskat läge: «Rubriken ska vara Välkommen», «Knappen borde vara grön»,
 *   «det ska stå 2025», «Jag vill att rubriken säger Välkommen». Inte när
 *   subjektet är en person («Jag ska vara ledig», «Du ska vara stolt»), och
 *   efter «det» bara med ett innehållsverb («det ska stå», inte «det ska bli
 *   kul»).
 * - något sajten ska ha: «Sidan ska ha en blå bakgrund», «Jag skulle vilja ha
 *   en större rubrik». Kräver ett sajtelement i meningen («Min kund måste få
 *   en offert» är ingen ändring).
 * - en möjlighetsfråga om ett sajtelement: «Kan rubriken vara större?»,
 *   «Kan vi ha en blå bakgrund?». Inte när den som frågar själv är subjekt
 *   («Kan jag få en faktura?», «Kan man se rubriken på mobilen?»).
 *
 * En mening som öppnar med ett frågeord («Vad ska stå i sidfoten?», «Borde
 * rubriken vara större?») eller är ett önskat läge med frågetecken är en ren
 * fråga och lyfts inte. Regeln väljer bara modell, aldrig en befogenhet.
 */
const WISH_MODAL = String.raw`(?:ska|skall|borde|bör|måste|behöver|should|must|needs\s+to|has\s+to)\s+` +
  String.raw`(?:(?:inte|ej|också|istället|hellre|nog|bara|alltid|aldrig|gärna|not|always|never)\s+){0,2}`;
const NOT_AFTER_PERSON = String.raw`(?<!(?<![\p{L}\p{N}_])(?:jag|vi|man|du|ni|det|i|we|you|it)\s+)`;
const CONTENT_VERB = "stå|heta|säga|synas|visas|bort|bytas|ändras|flyttas|tas|läggas|ersättas|say|read|show";
const STATE_VERB = `vara|bli|ligga|sitta|be|${CONTENT_VERB}`;
const OWNING_VERB = "ha|få|have|get";
const WISHED_STATE = uWordRegex(
  `${NOT_AFTER_PERSON}${WISH_MODAL}(?:${STATE_VERB})|` +
    String.raw`(?:det|it)\s+` + `${WISH_MODAL}(?:${CONTENT_VERB})|` +
    String.raw`(?:jag|vi)\s+(?:vill|skulle\s+vilja|önskar)(?:\s+(?:gärna|hellre|också|även))?\s+att` +
    String.raw`(?!\s+(?:du|ni)\s+(?:förklarar|berättar|beskriver|svarar))|` +
    String.raw`(?:i|we)\s+(?:want|would\s+like)\s+(?:the|it|this|that)`,
  "iu",
);
const WISHED_OWNING = uWordRegex(
  `${NOT_AFTER_PERSON}${WISH_MODAL}(?:${OWNING_VERB})|` +
    String.raw`(?:jag|vi)\s+(?:skulle\s+(?:gärna\s+)?vilja|vill\s+gärna)\s+ha`,
  "iu",
);
const ABILITY_QUESTION =
  /^[\s"'«»“”(]*(?:(?:kan|kunde|skulle|can|could)\s+(?!(?:jag|man|du|ni|i|you)\s)|går\s+det\s+att\s)/iu;
const ABILITY_VERB = uWordRegex(`${STATE_VERB}|${OWNING_VERB}`, "iu");
const SITE_ELEMENT = uWordRegex(
  "(?:under|huvud)?rubrik(?:en|er|erna)?|(?:knapp|bröd|bild)?text(?:en|er|erna)?|knapp(?:en|ar|arna)?|" +
    "(?:bakgrunds)?bild(?:en|er|erna)?|logg(?:a|an|or)|logotyp(?:en)?|logo|bakgrund(?:en)?|bakgrundsfärg(?:en)?|" +
    "färg(?:en|er|erna)?|meny(?:n|er)?|sidfot(?:en)?|sidhuvud(?:et)?|sektion(?:en|er|erna)?|typsnitt(?:et)?|" +
    "font(?:en)?|layout(?:en)?|design(?:en)?|(?:kontakt)?formulär(?:et)?|länk(?:en|ar|arna)?|ikon(?:en|er|erna)?|" +
    "(?:start)?sid(?:a|an|or|orna)|hero|header|footer|heading|title|button|image|background|colou?r",
  "iu",
);
const SENTENCE_SEPARATORS = /(?<=[?!.])\s+|[\r\n]+/u;

/** Pekar turen ut något att ändra på sajten utan att vara en order? */
export function isOpenClawSiteChangeWish(rawText: string): boolean {
  if (classifyAgentMessage({ role: "user", content: rawText }) === "internal") return false;
  return rawText.split(SENTENCE_SEPARATORS).some((part) => {
    const sentence = part.trim();
    if (!sentence || opensWithQuestionWord(sentence)) return false;
    if (ABILITY_QUESTION.test(sentence)) {
      return ABILITY_VERB.test(sentence) && SITE_ELEMENT.test(sentence);
    }
    if (/[?？]\s*$/u.test(sentence)) return false;
    return WISHED_STATE.test(sentence) || (WISHED_OWNING.test(sentence) && SITE_ELEMENT.test(sentence));
  });
}

/** Kundens senaste tur: senaste användartur som inte är Alinas eget uppslag. */
export function latestOpenClawCustomerTurn(
  messages: readonly OpenClawChatMessageLike[],
): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "user" || typeof message.content !== "string") continue;
    if (!message.content.trim() || isAgentLookupTurn(message.content)) continue;
    return message.content;
  }
  return "";
}

const AFFIRMATIVE_OPENING =
  /^[\s"'«»“”(]*(?:ja|japp|jajamän|jadå|yes|yep|yeah|ok(?:ej|ay)?|absolut|gärna|visst|kör)(?![\p{L}\p{N}_])/iu;

/**
 * H29: efter ett bygge kommenterar Alina resultatet och får fråga om en
 * ändring till («Ska vi inte också rätta rubriken?»). Ett ja på den frågan
 * namnger ingen ändring, så inget annat i regeln känner igen turen, men svaret
 * är förslaget kunden kör som det skrevs. Sant bara när kundens senaste tur
 * öppnar jakande, Alinas svar närmast före innehåller en fråga, och det svaret
 * var hennes kommentar till ett byggresultat. Väljer bara modell, aldrig en
 * befogenhet.
 */
export function acceptsPostBuildSuggestion(messages: readonly OpenClawChatMessageLike[]): boolean {
  let index = messages.length - 1;
  const isCustomerTurn = (message: OpenClawChatMessageLike | undefined) =>
    message?.role === "user" && typeof message.content === "string" &&
    Boolean(message.content.trim()) && !isAgentLookupTurn(message.content);
  while (index >= 0 && !isCustomerTurn(messages[index])) index -= 1;
  if (index < 0 || !AFFIRMATIVE_OPENING.test(messages[index]?.content ?? "")) return false;
  let asked = false;
  for (index -= 1; index >= 0; index -= 1) {
    const message = messages[index];
    const content = typeof message?.content === "string" ? message.content : "";
    if (!content.trim()) continue;
    if (message?.role === "assistant") {
      // Alinas svar närmast före avgör; äldre svar i samma tur är hennes läsrundor.
      if (!asked && !/[?？]/u.test(content)) return false;
      asked = true;
      continue;
    }
    if (message?.role !== "user" || isAgentLookupTurn(content)) continue;
    return asked && content.trimStart().startsWith(POST_BUILD_DIGEST_PREFIX);
  }
  return false;
}

export function decideOpenClawTurnNeed(input: {
  messages: readonly OpenClawChatMessageLike[];
  /** The client's per-turn consent (`resolveAgentActionConsent`): an order or a confirmed proposal. */
  buildConsent?: boolean;
  /** A post-build repair mission (`repairOnly` in the request). */
  repairOnly?: boolean;
  /** Pictures that ride along to the next build order. */
  hasAttachment?: boolean;
  /** The armed-autonomy power is on (server-resolved), so a mandate wake can act. */
  armedAutonomy?: boolean;
}): OpenClawTurnNeed {
  if (input.repairOnly) return "repair";
  const text = latestOpenClawCustomerTurn(input.messages).trim();
  // A mandate wake carries no per-turn consent, yet its answer is the next
  // build order and is sent by itself. The client only sends a wake while the
  // mandate is active; the server sees the power, not the mandate.
  if (text && input.armedAutonomy && isArmedWakeTurn(text)) return "change";
  if (text && CODE_TO_ANALYZE.test(text)) return "code";
  if (text && (
    decideOpenClawRoutingIntent({ messages: [{ role: "user", content: text }] }) === "review" ||
    BUG_HUNT.test(text) ||
    isExplicitOpenClawSiteReview(text)
  )) return "review";
  if (input.buildConsent || (text && composerAllowsAgentBuild({ mode: "auto", text }))) return "change";
  // The answer to a wish is a proposal the customer runs as written.
  if (text && isOpenClawSiteChangeWish(text)) return "change";
  // So is the answer to a yes on the change Alina asked about after a build.
  if (acceptsPostBuildSuggestion(input.messages)) return "change";
  if (input.hasAttachment) return "attachment";
  return "simple";
}

/**
 * PR-10 i ordvalsplanen (`alinaContextModel`, rad 61): turtypen ur
 * strukturerade signaler, utan kundens ord, för skuggloggen. Ändrar inget val:
 * modellvalet (H23) byts sist (D10). Signalerna: reparationsuppdrag
 * (misslyckat bygge), mandatets väckning (fast prefix), kundens medgivande
 * för turen, öppna fynd för versionen och bilder som följer med.
 */
export function decideOpenClawTurnNeedFromSignals(input: {
  messages: readonly OpenClawChatMessageLike[];
  repairOnly?: boolean;
  armedAutonomy?: boolean;
  buildConsent?: boolean;
  hasOpenFindings?: boolean;
  hasAttachment?: boolean;
}): OpenClawTurnNeed {
  if (input.repairOnly) return "repair";
  const text = latestOpenClawCustomerTurn(input.messages).trim();
  if (text && input.armedAutonomy && isArmedWakeTurn(text)) return "change";
  if (input.buildConsent) return "change";
  if (input.hasOpenFindings) return "review";
  if (input.hasAttachment) return "attachment";
  return "simple";
}

/**
 * PR-10: {@link resolveOpenClawChatModelRoute} utan kundens ord, för
 * skuggloggen. Samma tak och samma gäströute; turen räknas som en vanlig fråga
 * (`general`) och turtypen kommer ur {@link decideOpenClawTurnNeedFromSignals}.
 */
export function resolveOpenClawChatModelRouteFromSignals(input: {
  enabled: boolean;
  guest: boolean;
  messages: readonly OpenClawChatMessageLike[];
  codeContextMode?: OpenClawCodeContextMode;
  debug?: boolean;
  canAct?: boolean;
  buildConsent?: boolean;
  repairOnly?: boolean;
  hasAttachment?: boolean;
  hasOpenFindings?: boolean;
  armedAutonomy?: boolean;
}): OpenClawModelRoute {
  if (input.guest) return OPENCLAW_GUEST_ROUTE;
  return resolveOpenClawModelRoute({
    enabled: input.enabled,
    surface: "chat",
    routingIntent: "general",
    codeContextMode: input.codeContextMode,
    debug: input.debug,
    canAct: input.canAct || input.armedAutonomy,
    turnNeed: decideOpenClawTurnNeedFromSignals(input),
  });
}

/**
 * The whole rule for one chat turn. `canAct` is an edit power the server
 * already resolved; `buildConsent` comes from the client and only ever picks a
 * model, never a power.
 */
export function resolveOpenClawChatModelRoute(input: {
  enabled: boolean;
  guest: boolean;
  messages: readonly OpenClawChatMessageLike[];
  codeContextMode?: OpenClawCodeContextMode;
  debug?: boolean;
  canAct?: boolean;
  buildConsent?: boolean;
  repairOnly?: boolean;
  hasAttachment?: boolean;
  armedAutonomy?: boolean;
}): OpenClawModelRoute {
  if (input.guest) return OPENCLAW_GUEST_ROUTE;
  const customerText = latestOpenClawCustomerTurn(input.messages);
  return resolveOpenClawModelRoute({
    enabled: input.enabled,
    surface: "chat",
    routingIntent: decideOpenClawRoutingIntent({
      messages: customerText ? [{ role: "user", content: customerText }] : [],
    }),
    codeContextMode: input.codeContextMode,
    debug: input.debug,
    // The armed-autonomy power is itself an edit power.
    canAct: input.canAct || input.armedAutonomy,
    turnNeed: decideOpenClawTurnNeed(input),
  });
}

/** Röstspåret: högst så många ord räknas som kort vardagligt tal. */
export const ALINA_VOICE_SMALL_TALK_MAX_WORDS = 8;

/**
 * Röstspårets småprat, positivt definierat (granskningen av #2220), i två
 * ordgrupper. Minst ett ord ur grupperna måste finnas med. Avsiktligt utan
 * «ja», «kör» och «gör»: en bekräftelse som startar något («Ja, kör», «Gör
 * det») är inte småprat.
 *
 * Hälsning och tack: småprat också som svar på en fråga från Alina.
 */
const GREETING_THANKS_WORDS: ReadonlySet<string> = new Set([
  "hej", "hejsan", "hallå", "tjena", "tjenare", "morsning", "god", "morgon", "dag", "kväll", "natt",
  "hi", "hello", "hey", "morning", "evening",
  "tack", "tackar", "tusen", "thanks", "thank", "thx",
]);

/**
 * Medhåll och beröm: småprat bara när Alinas senaste meddelande inte var en
 * fråga. Efter en fråga är «Japp» eller «Perfekt» ett svar, en bekräftelse,
 * och turen får textchattens spår.
 */
const AGREE_PRAISE_WORDS: ReadonlySet<string> = new Set([
  "okej", "ok", "okay", "japp", "jaha", "aha", "mm", "mhm", "precis", "absolut", "visst", "självklart",
  "sure", "alright", "right",
  "bra", "jättebra", "superbra", "snyggt", "snygg", "fint", "fin", "toppen", "perfekt", "härligt",
  "underbart", "grymt", "kanon", "utmärkt", "jobbat", "gjort",
  "good", "great", "nice", "cool", "perfect", "awesome", "lovely", "excellent",
]);

/**
 * Ställde Alina en fråga i sitt sista stycke (SM-186)? Åtgärdsblock och stycken
 * utan bokstäver eller siffror (bara emoji) räknas inte, och ett frågetecken
 * var som helst i stycket räcker: en fråga följd av ett påstående, ett
 * åtgärdsblock eller en emoji är fortfarande en fråga.
 */
function lastParagraphAsks(part: string): boolean {
  const paragraphs = part.split(/\n\s*\n/u).filter((paragraph) => /[\p{L}\p{N}]/u.test(paragraph));
  return /[?？]/u.test(paragraphs.at(-1) ?? "");
}

/**
 * Ställde Alina en fråga sist i sitt senaste meddelande före kundens senaste
 * tur? Röstsvarets taldel (`[ALINA-TAL]`) räknas för sig, så en fråga sist i
 * den skrivna delen räknas också. Ren funktion över historiken; rutten skickar
 * svaret vidare som `afterAlinaQuestion`.
 */
export function alinaAskedBeforeLatestCustomerTurn(
  messages: readonly OpenClawChatMessageLike[],
): boolean {
  let index = messages.length - 1;
  const isCustomerTurn = (message: OpenClawChatMessageLike | undefined) =>
    message?.role === "user" && typeof message.content === "string" &&
    Boolean(message.content.trim()) && !isAgentLookupTurn(message.content);
  while (index >= 0 && !isCustomerTurn(messages[index])) index -= 1;
  for (index -= 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "assistant" || typeof message.content !== "string" || !message.content.trim()) continue;
    const visible = parseOpenClawMessage(message.content).visibleContent;
    return visible.split("[ALINA-TAL]").some(lastParagraphAsks);
  }
  return false;
}

/** Utfyllnadsord som får stå bredvid småpratsorden. Inga negationer. */
const SMALL_TALK_FILLER: ReadonlySet<string> = new Set([
  "alina", "så", "mycket", "verkligen", "riktigt", "väldigt", "helt", "vad", "det", "är", "ser", "ut",
  "låter", "blev", "du", "dig", "och", "nu", "ju", "då", "oj", "wow", "åh", "ha", "haha", "en", "ett",
  "much", "very", "really", "you", "so", "that", "it", "is", "looks", "sounds", "job", "work", "a",
]);

/**
 * Röstspåret (ägarbeslut 2026-12-12): hälsning, tack, medhåll eller beröm.
 * Kort ({@link ALINA_VOICE_SMALL_TALK_MAX_WORDS} ord), en vanlig tur
 * (`simple`), inget problem, och varje ord ur småpratsgrupperna eller
 * {@link SMALL_TALK_FILLER}, eller en hälsning som «Hur mår du?». Allt annat,
 * också ett kort påstående som «Loggan är borta», är inte småprat. Efter en
 * fråga från Alina (`afterAlinaQuestion`) räknas bara hälsning och tack.
 */
export function isAlinaVoiceSmallTalk(
  input: Parameters<typeof decideOpenClawTurnNeed>[0] & { afterAlinaQuestion?: boolean },
): boolean {
  const text = latestOpenClawCustomerTurn(input.messages).trim();
  if (!text || isOpenClawProblemTurn(text)) return false;
  const words = text.toLocaleLowerCase("sv").match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length === 0 || words.length > ALINA_VOICE_SMALL_TALK_MAX_WORDS) return false;
  if (decideOpenClawTurnNeed(input) !== "simple") return false;
  if (decideOpenClawRoutingIntent({ messages: [{ role: "user", content: text }] }) === "greeting") return true;
  if (/[?？]/u.test(text)) return false;
  const afterQuestion = input.afterAlinaQuestion ?? alinaAskedBeforeLatestCustomerTurn(input.messages);
  const allowed = (word: string) =>
    GREETING_THANKS_WORDS.has(word) || (!afterQuestion && AGREE_PRAISE_WORDS.has(word));
  return words.some(allowed) && words.every((word) => allowed(word) || SMALL_TALK_FILLER.has(word));
}

/**
 * Röstspårets hela regel för en tur (ägarbeslut 2026-12-12). Textchattens
 * spår ({@link resolveOpenClawChatModelRoute}) är golvet; röstspecifikt är
 * bara att problem går till `alina-init` och att småprat får gå snabbt
 * (`resolveAlinaVoiceRoute`). Flaggan av ger `alina-init` för alla röstturer,
 * även en utloggad i lokal dev.
 */
export function resolveAlinaVoiceChatRoute(
  input: Parameters<typeof resolveOpenClawChatModelRoute>[0] & {
    load: { fullCode: boolean; lookup: boolean; attachment: boolean };
    /** Öppna fynd för den ägarverifierade versionen (`[BUGGFYND]`). */
    hasOpenFindings?: boolean;
    /**
     * Alina ställde en fråga i sista stycket av sitt senaste meddelande
     * ({@link alinaAskedBeforeLatestCustomerTurn}). Saknas fältet läses det
     * ur `messages`.
     */
    afterAlinaQuestion?: boolean;
  },
): OpenClawModelRoute {
  if (!input.enabled) return { ...ALINA_INIT_ROUTE, reason: "routing_disabled" };
  const chatRoute = resolveOpenClawChatModelRoute(input);
  if (input.guest) return chatRoute;
  const smallTalk = isAlinaVoiceSmallTalk(input);
  const problem = isOpenClawProblemTurn(latestOpenClawCustomerTurn(input.messages)) ||
    (input.hasOpenFindings === true && !smallTalk);
  return resolveAlinaVoiceRoute(chatRoute, { ...input.load, problem, smallTalk });
}
