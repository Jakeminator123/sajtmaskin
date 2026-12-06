import rulesJson from "@/../config/domain-rules.json";
import { escapeRegexLiteral } from "@/lib/utils/unicode-word-boundary";

type KeywordGroup =
  | "hospitality"
  | "scaffoldHospitality"
  | "ecommerceIntent"
  | "scaffoldEcommerce";

interface DomainRuleConfig {
  domain: string;
  briefHint: string;
  keywords_sv: string[];
  keywords_en: string[];
  keywords_shared?: Partial<Record<KeywordGroup, string[]>>;
}

export const domainRules: readonly DomainRuleConfig[] = rulesJson;

function sharedKeywords(group: KeywordGroup): string[] {
  return domainRules.flatMap((rule) => rule.keywords_shared?.[group] ?? []);
}

export function buildDomainKeywordPattern(keywords: readonly string[]): RegExp {
  if (keywords.length === 0) return /(?!)/u;
  const alternation = keywords.map(escapeRegexLiteral).join("|");
  // Preserve the domain/scaffold boundary: underscores count as separators.
  return new RegExp(
    `(^|[^\\p{L}\\p{N}])(?:${alternation})(?=[^\\p{L}\\p{N}]|$)`,
    "iu",
  );
}

// These additions provide ecommerce veto evidence without classifying the site
// type. Food businesses (bageri, pizzeria, food truck …) live in the restaurant
// rule's shared groups, so they also classify a restaurant.
export const HOSPITALITY_KEYWORDS = [
  ...sharedKeywords("hospitality"),
  "catering",
  "öppettider",
  "opening hours",
];

export const SCAFFOLD_HOSPITALITY_KEYWORDS = [
  ...HOSPITALITY_KEYWORDS,
  ...sharedKeywords("scaffoldHospitality"),
  "gym",
  "yoga",
  "pilates",
  "terapeut",
  "therapist",
  "reservation",
];

export const STRONG_ECOMMERCE_INTENT = [
  ...sharedKeywords("ecommerceIntent"),
  "kassa",
  "nätbutik",
];

export const SCAFFOLD_ECOMMERCE_DOMAIN_KEYWORDS =
  sharedKeywords("scaffoldEcommerce");
