import {
  WEB_LOOKUP_MAX_PER_QUESTION,
  buildSourcePageTurn,
  buildWebLookupLimitTurn,
  buildWebLookupUnavailableTurn,
  buildWebSearchTurn,
  isSourcePageMentionedByCustomer,
  parseWebLookupAction,
} from "@/lib/openclaw/web-lookup";
import { consumeRateLimit, getClientId } from "@/lib/rate-limit";
import { validateSsrfTarget } from "@/lib/ssrf-guard";
import { WEBSITE_INPUT_URL_MAX_LENGTH } from "@/lib/website-input-url";
import type { LibraryToolProvider, LibraryToolResult } from "../tool-provider";

function failure(message: string): LibraryToolResult {
  return { ok: false, value: { error: message }, summary: message };
}

/** One server-owned budget per question, shared by all parallel calls and follow-up rounds.
 * Before the first build there is no engine chat or registered domain to authorise reads. */
export function createPreparationWebProvider(request: Request, userId: string, question: string): LibraryToolProvider {
  let lookups = 0;
  let awaitingApproval = false;
  return {
    id: "web",
    async tools() {
      return [
        {
          type: "function",
          function: {
            name: "read_source_page",
            description: "Läs en publik webbsidas rubriker och text inför en skiss. Använd adressen kunden skrev, även utan https://.",
            parameters: {
              type: "object", properties: { url: { type: "string", maxLength: WEBSITE_INPUT_URL_MAX_LENGTH } },
              required: ["url"], additionalProperties: false,
            },
          },
        },
        {
          type: "function",
          function: {
            name: "search_web",
            description: "Sök aktuell offentlig information på webben. Använd en kort sökfras utan privata uppgifter.",
            parameters: {
              type: "object", properties: { query: { type: "string", minLength: 2, maxLength: 200 } },
              required: ["query"], additionalProperties: false,
            },
          },
        },
      ];
    },
    async run(name, args, { signal, emit }) {
      signal.throwIfAborted();
      const lookup = parseWebLookupAction({ ...args, type: name });
      if (!lookup || lookup.type === "check_domain") return failure("Ogiltigt webbuppslag.");
      if (lookups >= WEB_LOOKUP_MAX_PER_QUESTION) return failure(buildWebLookupLimitTurn(lookup.type));
      if (lookup.type === "read_source_page") {
        const { url } = lookup;
        if (url.length > WEBSITE_INPUT_URL_MAX_LENGTH || !validateSsrfTarget(new URL(url)).ok) {
          return failure("Ogiltig webbadress. Be kunden om en publik sida.");
        }
        // Never trust a model-supplied approval, earlier tool output or project context.
        if (!isSourcePageMentionedByCustomer(url, [question])) {
          if (!awaitingApproval) emit({ type: "source_approval", url });
          awaitingApproval = true;
          return failure("Sidan är inte läst. Invänta kundens val på kortet Läs sidan eller Hoppa över.");
        }
      }

      // Reserve before the first await. Use the same account buckets as agent-lookup.
      lookups += 1;
      const bucket = lookup.type === "search_web" ? "openclaw:agent-web-search" : "openclaw:source-page";
      const decision = await consumeRateLimit(bucket, getClientId(request, { userId }), { failClosed: true });
      if (decision !== "allowed") return failure(buildWebLookupUnavailableTurn(lookup.type));
      signal.throwIfAborted();
      try {
        if (lookup.type === "read_source_page") {
          const { readPublicSourcePage } = await import("@/lib/webscraper");
          const page = await readPublicSourcePage(lookup.url, signal);
          if (!page.passages.length && !page.contact) return failure(buildWebLookupUnavailableTurn(lookup.type));
          if (page.contact) emit({ type: "source_contact", host: new URL(page.url).hostname, ...page.contact });
          return { ok: true, value: buildSourcePageTurn(page), summary: "Läste webbsidan" };
        }
        const { searchWebForAgent } = await import("@/lib/openclaw/agent-web-search.server");
        const result = await searchWebForAgent(lookup.query, { userId, signal });
        if (result.ok) {
          return { ok: true, value: buildWebSearchTurn({ query: lookup.query, ...result }), summary: "Sökte på webben" };
        }
      } catch {
        signal.throwIfAborted();
      }
      return failure(buildWebLookupUnavailableTurn(lookup.type));
    },
  };
}
