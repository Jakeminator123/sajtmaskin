/**
 * H23: Alinas modellval per tur i chatten (ägarbeslut 2026-12-07).
 *
 * Starka modellen väljs för turer som sannolikt ändrar sajten eller kräver en
 * djup genomgång: bygge, reparation, snabbändring, buggjakt, uttrycklig
 * granskning, bilaga eller kod att analysera. Dit hör också mandatets egna
 * väckningar under armerad autonomi: svaret på dem skickas av sig självt. Att
 * befogenheter är påslagna räcker inte längre; en enkel fråga eller småprat
 * från en ägare går till en lättare modell. Gäster får alltid den lätta
 * modellen (H04).
 *
 * Ren funktion utan nätverk. Den läser kundens senaste tur, inte Alinas egna
 * uppslag (`[Filinnehåll]`, `[Registerträffar]`): en läsrunda väljer modell
 * efter frågan den tjänar.
 */

import { composerAllowsAgentBuild, isExplicitOpenClawSiteReview } from "@/lib/builder/composer-route";
import { uWordRegex } from "@/lib/utils/unicode-word-boundary";
import { isAgentLookupTurn, isArmedWakeTurn } from "./agent-message-kind";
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
  if (input.hasAttachment) return "attachment";
  return "simple";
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
