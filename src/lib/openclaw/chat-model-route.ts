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
  OPENCLAW_GUEST_ROUTE,
  resolveOpenClawModelRoute,
  type OpenClawModelRoute,
  type OpenClawTurnNeed,
} from "./model-routing";

/** Buggjakt med vardagsord som granskningstermerna inte fångar. */
const BUG_HUNT = uWordRegex(
  "(?:funkar|fungerar|funkade|fungerade|syns|visas|laddar|laddas|öppnas) inte|" +
    "kraschar|kraschade|trasig|trasigt|trasiga|går sönder|gick sönder|" +
    "broken|crash(?:es|ed)?|not working|does(?:n['’]t| not) work|error|exception|stack ?trace",
  "iu",
);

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
