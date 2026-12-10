/**
 * Klassning av Sajtagentens meddelanden för den gemensamma builderchatten.
 *
 * Interna väckningar (`[Automatisk fortsättning]`, `[Automatisk väckning]`,
 * `[Byggresultat]`) skickas genom samma `send` som användartext så att
 * modellen får dem som user-turer. I chatten får de däremot aldrig se ut som
 * något användaren skrev: de renderas som en kort statusrad.
 *
 * `kind` sätts när meddelandet skapas; prefixkontrollen är fallback för
 * rader som persisterats innan fältet fanns.
 */

export type AgentMessageKind = "chat" | "internal";

export interface AgentMessageKindInput {
  role: "user" | "assistant";
  content: string;
  kind?: AgentMessageKind | null;
}

export const POST_BUILD_DIGEST_PREFIX = "[Byggresultat]";

export function isPostBuildDigestTurn(message: AgentMessageKindInput): boolean {
  return message.role === "user" && classifyAgentMessage(message) === "internal" &&
    message.content.trimStart().startsWith(POST_BUILD_DIGEST_PREFIX);
}

/** Prefix → statusrad. Ordningen spelar ingen roll; prefixen är disjunkta. */
const INTERNAL_TURN_LABELS: ReadonlyArray<{ prefix: string; label: string }> = [
  { prefix: "[Automatisk fortsättning]", label: "Alina läser byggresultatet" },
  { prefix: "[Automatisk väckning]", label: "Alina förbereder nästa steg" },
  { prefix: POST_BUILD_DIGEST_PREFIX, label: "Alina tittar på den nya versionen" },
  { prefix: "[Filinnehåll]", label: "Alina läser filer" },
  { prefix: "[Registerträffar]", label: "Alina söker i registren" },
  { prefix: "[Registerkatalog]", label: "Alina söker i registerkatalogen" },
  { prefix: "[Blockkälla]", label: "Alina läser ett blocks källa" },
  { prefix: "[Webbsökning]", label: "Alina söker på webben" },
  { prefix: "[Webbsida]", label: "Alina läser en webbsida" },
  { prefix: "[Domänkoll]", label: "Alina kollar domännamn" },
  { prefix: "[Sidbild]", label: "Alina tittar på sidan" },
];

/**
 * Uppslagsturer: svaret på agentens egen läsning (`read_files`),
 * registersökning (`search_components`), registerkatalogen
 * (`search_registries`), blockkälla (`view_component`) eller webb- och
 * domänuppslag (`web-lookup.ts`) och sidbild (`view_page`). De tjänar
 * kundfrågan före dem, så medgivande och uppdrag läses från den frågan och
 * inte från uppslaget.
 */
const AGENT_LOOKUP_TURN_PREFIXES: readonly string[] = [
  "[Filinnehåll]", "[Registerträffar]", "[Registerkatalog]", "[Blockkälla]", "[Webbsökning]", "[Webbsida]", "[Domänkoll]",
  "[Sidbild]",
];

export function isAgentLookupTurn(content: string): boolean {
  const trimmed = content.trimStart();
  return AGENT_LOOKUP_TURN_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

/**
 * Carries the current round a lookup (files, web, register, domain, block
 * source)? The round starts after the customer's latest own turn, the same
 * boundary as `compactOpenClawReadHistory`, so a lookup before Alina's latest
 * reply in this round still counts.
 */
export function hasOpenClawLookupSinceCustomerTurn(
  messages: readonly { role: string; content: string }[],
): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== "user" || !message.content.trim()) continue;
    if (isAgentLookupTurn(message.content)) return true;
    return false;
  }
  return false;
}

/**
 * Uppslag som bär text från en främmande webbplats (sökresultat, läst sida)
 * eller tredje parts beskrivningar (registerkatalogen). Ett svar efter dem
 * ärver inte kundens byggmedgivande: en sida får inte kunna starta ett bygge
 * eller en snabbändring, så åtgärden blir ett förslag som kunden klickar på
 * (#2025 F2).
 */
const AGENT_WEB_TEXT_TURN_PREFIXES: readonly string[] = ["[Webbsökning]", "[Webbsida]", "[Registerkatalog]"];

export function isAgentWebTextTurn(content: string): boolean {
  const trimmed = content.trimStart();
  return AGENT_WEB_TEXT_TURN_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

/**
 * Mandatväckningar: turerna det armerade mandatet skickar själv
 * (`armed-continuation.ts`). Alinas svar på dem är nästa steg i mandatet och
 * skickas av sig självt, utan klientens medgivande per tur.
 */
const ARMED_WAKE_TURN_PREFIXES: readonly string[] = ["[Automatisk fortsättning]", "[Automatisk väckning]"];

export function isArmedWakeTurn(content: string): boolean {
  const trimmed = content.trimStart();
  return ARMED_WAKE_TURN_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

export const AGENT_INTERNAL_TURN_PREFIXES: readonly string[] = INTERNAL_TURN_LABELS.map(
  (entry) => entry.prefix,
);

function matchInternalPrefix(content: string): { prefix: string; label: string } | null {
  const trimmed = content.trimStart();
  for (const entry of INTERNAL_TURN_LABELS) {
    if (trimmed.startsWith(entry.prefix)) return entry;
  }
  return null;
}

/** Är det här en maskinskapad tur som inte ska visas som användarbubbla? */
export function classifyAgentMessage(message: AgentMessageKindInput): AgentMessageKind {
  if (message.kind === "internal") return "internal";
  if (message.kind === "chat") return "chat";
  if (message.role !== "user") return "chat";
  return matchInternalPrefix(message.content) ? "internal" : "chat";
}

/** Kort svensk statusrad för en intern tur. */
export function describeInternalAgentTurn(content: string): string {
  return matchInternalPrefix(content)?.label ?? "Alina arbetar vidare";
}
