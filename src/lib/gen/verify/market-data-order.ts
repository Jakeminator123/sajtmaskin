import { stripFocusPointAppendix } from "@/lib/builder/focus-point-prompt";
import type { Message, Version } from "@/lib/db/chat-repository/types";
import { readVersionSnapshotSource } from "@/lib/gen/context/version-snapshot-source";
import type { CodeFile } from "@/lib/gen/parser";
import { uWordRegex } from "@/lib/utils/unicode-word-boundary";
import { extractRealUserRequest } from "./version-customer-order";

const market = uWordRegex("aktie(?:r|sajt(?:en)?|kurs(?:er|erna)?|värde(?:t|n)?|data|priser?)?|börs(?:en|sajt(?:en)?|kurser(?:na)?|data|koppling(?:en)?)?|marknadsdata(?:källa|källan)?|stock(?:s| prices?| quotes?)?|market data|equity prices?|share prices?|exchange rates?", "i");
const live = uWordRegex("realtid(?:s?[ -]?(?:data|kurser|uppdateringar))?|live(?:data|kurser)?|verklig(?:a|t)?|aktuell(?:a|t)?|real[ -]?time|real|current|streaming", "i");
const request = uWordRegex("koppla(?:s|de)?|anslut(?:a)?|hämta|visa|vill|bygg|skapa|ska|skall|behöver|använd|gör|lägg|uppdatera|se|connect|fetch|show|use|build|add|display|want|need|update|stream", "i");
const removeFeed = uWordRegex("(?:ta bort|koppla bort|utan|ingen|inga|avaktivera|remove|disable|without|no)\\s+(?:(?:den|de|the|någon|any)\\s+)?(?:live(?:data|kurser)?|realtid\\p{L}*|verklig\\p{L}*\\s+marknadsdata\\p{L}*|börskoppling\\p{L}*|real[ -]?time|market data feed)", "i");
const demoOnly = uWordRegex("(?:använd|visa|behåll|byt till|use|show|keep|switch to)\\s+(?:enbart|endast|bara|only)\\s+(?:demo(?:data|kurser)?|mock(?:ed)?(?: data)?|statisk(?:a)?\\s+kurser)", "i");
const skipAction = uWordRegex("(?:anslut|koppla|visa|hämta|använd)\\s+inte|(?:do not|don't|never)\\s+(?:connect|show|use|fetch)", "i");
const conditionalFallback = uWordRegex("fallback|reservläge|vid avbrott|om|if|when", "i");

function readMarketOrder(text: string): string | false | undefined {
  const clauses = stripFocusPointAppendix(text).normalize("NFC").split(/[.!?;\n]+|\s+(?:men|but)\s+/iu);
  let order: string | false | undefined;
  for (const clause of clauses) {
    const demo = demoOnly.exec(clause);
    const onlyDemo = demo && !conditionalFallback.test(clause.slice(demo.index)) &&
      (market.test(clause) || clause.trim() === demo[0]);
    if (onlyDemo || (market.test(clause) && (removeFeed.test(clause) || skipAction.test(clause)))) {
      order = false;
    } else if (market.test(clause) && live.test(clause) && request.test(clause)) {
      order = clause.trim();
    }
  }
  return order;
}

type OrderMessage = Pick<Message, "id" | "role" | "content" | "ui_parts">;
type OrderVersion = Pick<Version, "id" | "message_id" | "edit_kind" | "parent_version_id">;

/** Follow the selected version's saved source links. A newer sibling's order never applies. */
export function marketDataOrderForVersion(messages: readonly OrderMessage[], version: OrderVersion): string | undefined {
  if (version.edit_kind === "imported_repo") return;
  const findAssistant = (id: string, before: number) => {
    for (let i = before - 1; i >= 0; i--) {
      const message = messages[i];
      if (message.role === "assistant" && message.ui_parts?.some(part =>
        (part.type === "version-design-plan" || part.type === "version-snapshot-source" ||
          part.type === "version-instruction-dossiers") && part.versionId === id)) return i;
    }
    return -1;
  };
  let id = version.message_id ? version.id : version.parent_version_id;
  let index = version.message_id ? messages.findIndex(m => m.id === version.message_id)
    : id ? findAssistant(id, messages.length) : -1;
  while (id && index >= 0) {
    const pinned = messages[index];
    // Quick edits can have assistant-only receipts. The preceding chat turn
    // is not their order, but a recorded source version can still carry one.
    const user = pinned.role === "user" ? pinned
      : pinned.role === "assistant" && !(id === version.id && version.edit_kind === "quick_edit") ? messages[index - 1] : undefined;
    const text = extractRealUserRequest(user);
    const order = text && readMarketOrder(text);
    if (order != null) return order || undefined;
    const source = readVersionSnapshotSource(messages[index].ui_parts, id);
    if (!source) return;
    id = source.versionId;
    index = findAssistant(id, index);
  }
}

export type MarketDataSource = "demo_only" | "no_source_found" | "possible_source";

// A static inspection can establish an offline demo, never a successful live quote.
// Leave unfamiliar transports, SDKs and embedded widgets eligible for release.
// A same-origin read can lead to a demo route. Inspect that route's own
// upstream reads, and count external rewrites when the upstream lives outside Next.
const outboundRead = /\b(?:fetch|useSWR|axios(?:\.(?:get|post|request))?|https?\.(?:get|request)|request)\s*(?:<[^>\n]*>\s*)?\((?!\s*["'\x60]\/(?!\/))/i;
const dataClient = /\b(?:new\s+(?:XMLHttpRequest|WebSocket|EventSource)|graphql)\s*\(|\.(?:query|subscribe|aggregate|findMany|getQuotes?|quoteSummary|execute|select)\s*[(<]/i;
const embeddedFeed = /<(?:iframe|script)\b[^>]*\bsrc\s*=|\b(?:loadExternalScript|new\s+TradingView\.widget)\s*\(/i;
const providerImport = /(?:from\s*|(?:require|import)\s*\()\s*["'](?!\.|@\/|\/)[^"']*(?:finance|market-data|stock-api|quotes-sdk|feed-sdk|finnhub|alphavantage|twelvedata)[^"']*["']/i;
const externalModule = /(?:from\s*|(?:require|import)\s*\()\s*["'](?!\.|@\/|\/|react(?:[/"'-])|next[/"']|server-only["'])[^"']+["']/i;
const indirectRead = /\b(?:await|return)\s+[\w$]+(?:\.[\w$]+)*\.(?:get|read|load|latest|quote|series|prices|history|subscribe)[\w$]*\s*[(<]/i;
const externalRewrite = /["']?destination["']?\s*:\s*(?:["'\x60](?:https?:)?\/\/|process\.env\b|\x60\$\{)/i;
const marketArtifact = /stock|ticker|quote|market.?data|aktie|börs|marknadsdata/i;
const demoArtifact = /demo(?:data|kurser)?|mock(?:ed|data)?|simulat(?:ed|ion)|serverflödet är inte anslutet|not connected/i;

export function inspectMarketDataSource(files: readonly CodeFile[]): MarketDataSource {
  let explicitDemo = false;
  for (const file of files) {
    if (/(?:^|\/)(?:next\.config\.[cm]?[jt]s|vercel\.json)$/i.test(file.path) && externalRewrite.test(file.content)) {
      return "possible_source";
    }
    if (!/\.(?:[cm]?[jt]sx?|html|vue|svelte|py|rb|php)$/i.test(file.path) ||
        /(?:^|\/)(?:__tests__|fixtures)\//i.test(file.path) || /\.(?:test|spec)\.[jt]sx?$/i.test(file.path)) continue;
    // A standalone contact/telemetry function cannot supply chart values.
    if (/(?:^|\/)(?:contact|analytics|telemetry)(?:[/.]|$)/i.test(file.path) && !marketArtifact.test(file.content)) continue;
    if (outboundRead.test(file.content) || dataClient.test(file.content) ||
        embeddedFeed.test(file.content) || providerImport.test(file.content)) return "possible_source";
    if (marketArtifact.test(file.path) || marketArtifact.test(file.content)) {
      if (externalModule.test(file.content) && indirectRead.test(file.content)) return "possible_source";
      if (demoArtifact.test(file.content)) explicitDemo = true;
    }
  }
  return explicitDemo ? "demo_only" : "no_source_found";
}

export function pendingMarketDataOrder(messages: readonly OrderMessage[], version: OrderVersion, files: readonly CodeFile[]) {
  const order = marketDataOrderForVersion(messages, version);
  return order && inspectMarketDataSource(files) !== "possible_source" ? order : undefined;
}
