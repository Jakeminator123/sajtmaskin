import { createHash } from "node:crypto";
import { MAX_SOURCE_PHOTOS } from "@/lib/builder/preparation/types";
import type { SourcePhotoOffer } from "../contract";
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
  const pages: SourcePhotoOffer[] = [];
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
            name: "suggest_source_photos",
            description: "Markera relevanta bildnummer från en bildlista du just läst. Ingen bild sparas. Kunden måste välja själv.",
            parameters: {
              type: "object", properties: {
                page: { type: "integer", minimum: 1, maximum: WEB_LOOKUP_MAX_PER_QUESTION },
                numbers: { type: "array", items: { type: "integer", minimum: 1, maximum: 20 }, minItems: 1, maxItems: MAX_SOURCE_PHOTOS },
              }, required: ["page", "numbers"], additionalProperties: false,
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
      if (name === "suggest_source_photos") {
        const page = typeof args.page === "number" && Number.isInteger(args.page) ? pages[args.page - 1] : undefined;
        const numbers = args.numbers;
        if (!page || !Array.isArray(numbers) || !numbers.length || numbers.length > MAX_SOURCE_PHOTOS ||
          numbers.some((n) => !Number.isInteger(n) || n < 1 || n > page.photos.length)) {
          return failure("Välj bara bildnummer från en bildlista i den här frågan.");
        }
        emit({ type: "source_photos", pageUrl: page.pageUrl,
          photos: page.photos.map((photo, i) => ({ ...photo, recommended: numbers.includes(i + 1) })) });
        return { ok: true, value: "Bilderna är föreslagna. Kunden måste godkänna dem före användning.", summary: "Föreslog bilder" };
      }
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
          // Only the guarded reader can supply URLs. The model sees numbered descriptions and can rank them.
          // A full-size image may also appear separately (e.g. as the page's social preview).
          const seen = new Set<string>();
          const claim = (value: string) => {
            const url = URL.parse(value);
            if (seen.has(value) || url?.protocol !== "https:" || url.username || url.password ||
              /\.(?:svg|ico|avif)$/i.test(url.pathname) || !validateSsrfTarget(url).ok) return false;
            seen.add(value);
            return true;
          };
          const photo = (url: string) => ({ url, sourceKey: createHash("sha256").update(url).digest("hex") });
          const photos = (page.images ?? []).flatMap(({ url, alt, kind, larger }) => {
            if (kind === "logo" || !claim(url)) return [];
            const sizes = larger?.filter(claim).map(photo);
            return [{
              ...photo(url), ...(sizes?.length && { larger: sizes }),
              alt: (alt ?? "").replace(/\s+/g, " ").trim().slice(0, 120), recommended: false,
            }];
          }).slice(0, 20);
          if (!page.passages.length && !page.contact && !photos.length) return failure(buildWebLookupUnavailableTurn(lookup.type));
          if (page.contact) emit({ type: "source_contact", host: new URL(page.url).hostname, ...page.contact });
          if (photos.length) {
            pages.push({ pageUrl: page.url, photos });
            emit({ type: "source_photos", pageUrl: page.url, photos });
          }
          const photoList = photos.length ? `Bildlista, page ${pages.length}. Ej godkända bilder: ` +
            JSON.stringify(photos.map((p, i) => [i + 1, p.alt.slice(0, 70) || "Okänt motiv"])) : undefined;
          return { ok: true, value: buildSourcePageTurn({ ...page, photoList }), summary: "Läste webbsidan" };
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
