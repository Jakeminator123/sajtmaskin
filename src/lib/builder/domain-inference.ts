/**
 * Canonical domain/site-type inference.
 *
 * Rules and shared domain keywords live in `config/domain-rules.json`.
 *
 * Consumed by:
 * - site-brief-generation.ts  (site-type hint for brief LLM prompt)
 * - scaffold-query-context.ts (maps `domainProfile` into scaffold keyword hints)
 */

import { buildDomainKeywordPattern, domainRules } from "./domain-keywords";

export const DOMAIN_PROFILES = [
  "restaurant",
  "hotel",
  "spa-salon",
  "clinic",
  "event-venue",
  "ecommerce",
  "portfolio",
  "saas",
  "agency",
  "education",
  "real-estate",
  "general",
] as const;

export type DomainProfile = (typeof DOMAIN_PROFILES)[number];

interface DomainRule {
  domain: DomainProfile;
  briefHint: string;
  pattern: RegExp;
}

const DOMAIN_RULES: DomainRule[] = domainRules.map((entry) => ({
  domain: entry.domain as DomainProfile,
  briefHint: entry.briefHint,
  pattern: buildDomainKeywordPattern([
    ...entry.keywords_sv,
    ...entry.keywords_en,
    ...Object.values(entry.keywords_shared ?? {}).flat(),
  ]),
}));

export function isDomainProfile(value: string): value is DomainProfile {
  return (DOMAIN_PROFILES as readonly string[]).includes(value);
}

export function inferDomain(prompt: string): DomainProfile {
  const lower = prompt.toLowerCase();
  for (const rule of DOMAIN_RULES) {
    if (rule.pattern.test(lower)) {
      return rule.domain;
    }
  }
  return "general";
}

export function inferSiteTypeHintFromDomain(prompt: string): string | null {
  const lower = prompt.toLowerCase();
  for (const rule of DOMAIN_RULES) {
    if (rule.pattern.test(lower)) {
      return rule.briefHint;
    }
  }
  return null;
}
