import { stripFocusPointAppendix } from "@/lib/builder/focus-point-prompt";
import type { Message, Version } from "@/lib/db/chat-repository/types";
import { readVersionSnapshotSource } from "@/lib/gen/context/version-snapshot-source";
import { readVersionOrderOrigin } from "@/lib/gen/context/version-order-origin";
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

type OrderMessage = Pick<Message, "id" | "role" | "content" | "ui_parts"> & Partial<Pick<Message, "created_at">>;
type OrderVersion = Pick<Version, "id" | "message_id" | "edit_kind" | "parent_version_id"> & Partial<Pick<Version, "created_at">>;

/** Follow the selected version's saved source links. A newer sibling's order never applies. */
export function marketDataOrderForVersion(messages: readonly OrderMessage[], version: OrderVersion, quickEditVersionIds: readonly string[] = []): string | undefined {
  if (version.edit_kind === "imported_repo") return;
  const findAssistant = (id: string, before: number) => {
    for (let i = before - 1; i >= 0; i--) {
      const message = messages[i];
      if (message.role === "assistant" && message.ui_parts?.some(part =>
        (part.type === "version-design-plan" || part.type === "version-snapshot-source" ||
          part.type === "version-instruction-dossiers" || part.type === "version-order-origin") && part.versionId === id)) return i;
    }
    return -1;
  };
  let id = version.message_id ? version.id : version.parent_version_id;
  let index = version.message_id ? messages.findIndex(m => m.id === version.message_id)
    : id ? findAssistant(id, messages.length) : -1;
  while (id && index >= 0) {
    const pinned = messages[index];
    const origin = pinned.role === "assistant" && readVersionOrderOrigin(pinned.ui_parts, id);
    if (origin) {
      const stored = messages.findIndex((message, offset) => offset < index && message.id === origin.messageId);
      if (stored < 0) return;
      id = origin.versionId;
      index = stored;
      continue;
    }
    const isQuickEdit = (id === version.id && version.edit_kind === "quick_edit") || quickEditVersionIds.includes(id);
    const hasCustomerTurn = pinned.role === "assistant" && !isQuickEdit;
    if (hasCustomerTurn) {
      // Older repairs lack an origin part. The original receipt takes precedence
      // over an intervening user turn, which may belong to a sibling version.
      // A draft's first assistant row and version are inserted in one transaction.
      let earlier = findAssistant(id, index);
      if (earlier < 0 && id === version.id && version.created_at && pinned.created_at !== version.created_at) {
        const atCreation = messages.slice(0, index).filter(message =>
          message.role === "assistant" && message.created_at === version.created_at);
        if (atCreation.length === 1) earlier = messages.indexOf(atCreation[0]);
      }
      if (earlier >= 0) { index = earlier; continue; }
    }
    // Quick edits can have assistant-only receipts with no customer turn.
    const user = pinned.role === "user" ? pinned : hasCustomerTurn ? messages[index - 1] : undefined;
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
const transportRead = /(?:\b(?:fetch|useSWR|axios(?:\.(?:get|post|request))?|https?\.(?:get|request)|request|new\s+(?:WebSocket|EventSource)|graphql)|\.(?:query|subscribe|aggregate|findMany|getQuotes?|quotes?|quoteSummary|execute|select))\s*(?:<[^>\n]*>\s*)?\(\s*([^,\n)]*)/gi;
const embeddedSource = /(?:<(?:iframe|script)\b[^>]*?\bsrc\s*=\s*\{?|\bloadExternalScript\s*\()\s*["'\x60]([^"'\x60]+)["'\x60]/gi;
const providerImport = /(?:from\s*|(?:require|import)\s*\()\s*["'](?!\.|@\/|\/)[^"']*(?:finance|market-data|stock-api|quotes-sdk|feed-sdk|finnhub|alphavantage|twelvedata)[^"']*["']/i;
const externalModule = /(?:from\s*|(?:require|import)\s*\()\s*["'](?!\.|@\/|\/|react(?:[/"'-])|next[/"']|server-only["'])[^"']+["']/i;
const indirectRead = /\b(?:await|return)\s+[\w$]+(?:\.[\w$]+)*\.(?:[\w$]*(?:quote|price|candle|ticker)[\w$]*|history|series)\s*[(<]/i;
const externalRewrite = /["']?destination["']?\s*:\s*(?:["'\x60](?:https?:)?\/\/|process\.env\b|\x60\$\{)/i;
const marketArtifact = /stock|ticker|quote|market.?data|exchange.?rate|prices?|aktie|börs|marknadsdata|valutakurs/i;
const marketProvider = /tradingview|finance\.yahoo|finnhub|alphavantage|twelvedata/i;
const financialTarget = /stock[-_ ]?(?:prices?|quotes?|charts?)|tickers?|ohlc|market[-_ ]?data|exchange[-_ ]?rates?|aktiekurs|börskurs|marknadsdata|valutakurs|[?&]symbol=/i;
const marketModule = /(?:^|\/)(?:stocks?|equities|quotes?|prices?|börs|aktier)(?:[/.]|$)/i;
const feedPath = /\/(?:quotes?|prices?|candles?|charts?)(?:[./?#]|$)/i;
const feedParameter = /(?:quote|price|candle|feed|symbol)/i;
const readsPriceField = /\b(?:return|yield)\s+[\w$]+(?:\??\.[\w$]+)*\??\.(?:price|lastPrice|close|bid|ask)\b/i;
const demoArtifact = /demo(?:data|kurser)?|mock(?:ed|data)?|simulat(?:ed|ion)|serverflödet är inte anslutet|not connected/i;

function hasMarketRead(file: CodeFile): boolean {
  const scoped = financialTarget.test(file.path) || marketModule.test(file.path) || providerImport.test(file.content);
  for (const [call, argument] of file.content.matchAll(transportRead)) {
    const literal = /^["'\x60]([^"'\x60]*)/.exec(argument)?.[1];
    if (literal?.startsWith("/") && !literal.startsWith("//")) continue;
    if (financialTarget.test(call) || marketProvider.test(argument)) return true;
    if (scoped && (readsPriceField.test(file.content) || (literal === undefined ? feedParameter.test(call) : feedPath.test(literal)))) return true;
  }
  if (/\bnew\s+TradingView\.widget\s*\(/i.test(file.content)) return true;
  for (const [, url] of file.content.matchAll(embeddedSource)) {
    if (marketProvider.test(url) || financialTarget.test(url) || (scoped && feedPath.test(url))) return true;
  }
  return scoped && externalModule.test(file.content) && indirectRead.test(file.content);
}

export function inspectMarketDataSource(files: readonly CodeFile[]): MarketDataSource {
  let explicitDemo = false;
  for (const file of files) {
    if (/(?:^|\/)(?:next\.config\.[cm]?[jt]s|vercel\.json)$/i.test(file.path)) {
      // Relate the external destination to its own rewrite, not another route.
      const entries = file.content.match(/\{(?:[^{}]|\$\{[^{}]*\})*\}/g) ?? [];
      if (entries.some(entry => {
        if (!externalRewrite.test(entry)) return false;
        const source = /["']?source["']?\s*:\s*["'\x60]([^"'\x60]+)/i.exec(entry)?.[1] ?? "";
        const destination = /["']?destination["']?\s*:\s*["'\x60]?([^,"'\x60}]+)/i.exec(entry)?.[1] ?? "";
        return marketProvider.test(destination) || financialTarget.test(destination) ||
          ((financialTarget.test(source) || marketModule.test(source)) && (feedPath.test(destination) || /process\.env\b|\$\{/.test(destination)));
      })) {
        return "possible_source";
      }
      continue;
    }
    if (!/\.(?:[cm]?[jt]sx?|html|vue|svelte|py|rb|php)$/i.test(file.path) ||
        /(?:^|\/)(?:__tests__|fixtures)\//i.test(file.path) || /\.(?:test|spec)\.[jt]sx?$/i.test(file.path)) continue;
    if (hasMarketRead(file)) return "possible_source";
    if ((marketArtifact.test(file.path) || marketArtifact.test(file.content)) && demoArtifact.test(file.content)) explicitDemo = true;
  }
  return explicitDemo ? "demo_only" : "no_source_found";
}

export function pendingMarketDataOrder(messages: readonly OrderMessage[], version: OrderVersion, files: readonly CodeFile[], quickEditVersionIds?: readonly string[]) {
  const order = marketDataOrderForVersion(messages, version, quickEditVersionIds);
  return order && inspectMarketDataSource(files) !== "possible_source" ? order : undefined;
}
