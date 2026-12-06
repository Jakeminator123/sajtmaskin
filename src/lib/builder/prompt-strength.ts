/**
 * Deterministic strength check for a first-build order.
 *
 * A short order that names a business but leaves the content open ("Rörmokare
 * Lasse", "frisör i Malmö") gives the Deep Brief nothing to plan from. Since
 * the brief is the single owner of content scope, that order becomes a name
 * and a contact line. `weak` lets the brief fill in the sections a visitor of
 * that kind of business conventionally needs — and report them as assumptions.
 *
 * The check is deliberately conservative: an order that limits its own scope
 * ("bara namn och telefon", "två sektioner") or names two or more of its parts
 * is left exactly as written.
 */
import { uWordRegex } from "@/lib/utils/unicode-word-boundary";

export type PromptStrengthReason =
  | "empty"
  | "short_open_order"
  | "long_enough"
  | "scope_limited"
  | "structure_named";

export type PromptStrengthAssessment = {
  strength: "weak" | "ok";
  words: number;
  reason: PromptStrengthReason;
};

/** At or below this many words an order rarely describes its own content. */
export const WEAK_PROMPT_MAX_WORDS = 30;

/**
 * This many named pages/sections means the customer already planned the page.
 * Two is enough: "med tjänster och kontakt" is a plan, and widening it to four
 * to six sections would overrule the customer.
 */
const NAMED_PARTS_FOR_OK = 2;

const WORD = /[\p{L}\p{N}]+(?:[-'’][\p{L}\p{N}]+)*/gu;

/** The customer asks for less on purpose. Never widen such an order. */
const SCOPE_LIMITER = uWordRegex(
  [
    "bara",
    "endast",
    "enbart",
    "inget\\s+(?:annat|mer)",
    "ingenting\\s+(?:annat|mer)",
    "inga\\s+(?:andra|fler)",
    "(?:digitalt\\s+)?visitkort",
    "kommer\\s+snart",
    "only",
    "just",
    "nothing\\s+(?:else|more)",
    "no\\s+(?:other|more)",
    "business\\s+card",
    "coming\\s+soon",
    "under\\s+construction",
    "placeholder",
  ].join("|"),
  "iu",
);

/** A stated number of sections ("två sektioner", "3 sections") is a plan of its own. */
const SECTION_COUNT = uWordRegex(
  "(?:\\d+|en|ett|två|tre|fyra|fem|sex|sju|åtta|nio|tio|one|two|three|four|five|six|seven|eight|nine|ten)" +
    "\\s+(?:[\\p{L}-]+\\s+)?(?:sektion(?:er)?|sections?)",
  "iu",
);

/** Page and section nouns. Each group counts once however it is spelled. */
const NAMED_PARTS = [
  "tjänst(?:er|erna)?|services?",
  "pris(?:er|erna|lista|listan)?|pricing|prices?",
  "om\\s+(?:oss|mig|företaget)|about",
  "kontakt(?:sida|sidan|uppgifter|formulär)?|contact",
  "galleri(?:et)?|bildgalleri|gallery",
  "faq|vanliga\\s+frågor|frågor\\s+och\\s+svar",
  "meny(?:n)?|menu",
  "blogg(?:en)?|blog|nyheter|news",
  "omdömen|recensioner|referenser|kundcase|testimonials?|reviews?",
  "bokning(?:ar)?|boka|booking",
  "öppettider|opening\\s+hours",
  "portfolio|projekt(?:en)?|projects?",
  "team(?:et)?|personal(?:en)?|medarbetare",
  "produkt(?:er|erna)?|products?|sortiment(?:et)?",
  "karta(?:n)?|hitta\\s+hit|map",
  "hero|sidfot|footer|sektion(?:er|erna)?|sections?|undersid(?:a|or)|sidor|pages",
].map((source) => uWordRegex(source, "iu"));

function countWords(text: string): number {
  return text.match(WORD)?.length ?? 0;
}

export function assessPromptStrength(text: string): PromptStrengthAssessment {
  const order = text.normalize("NFC").trim();
  const words = countWords(order);
  if (words === 0) return { strength: "ok", words, reason: "empty" };
  if (words > WEAK_PROMPT_MAX_WORDS) return { strength: "ok", words, reason: "long_enough" };
  if (SCOPE_LIMITER.test(order) || SECTION_COUNT.test(order)) {
    return { strength: "ok", words, reason: "scope_limited" };
  }
  const namedParts = NAMED_PARTS.filter((part) => part.test(order)).length;
  if (namedParts >= NAMED_PARTS_FOR_OK) return { strength: "ok", words, reason: "structure_named" };
  return { strength: "weak", words, reason: "short_open_order" };
}
