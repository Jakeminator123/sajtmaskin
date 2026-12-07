import { describe, expect, it } from "vitest";
import { CREDIT_PACKAGES, PREVIOUS_CREDIT_PACKAGE_SIZES } from "@/lib/billing/credit-packages";
import { COMPARISON_COPY } from "./comparison-copy";
import { INDUSTRY_COPY } from "./industry-copy";
import { SEO_INDUSTRY_SLUGS } from "./registry";
import {
  TOOL_COMPARISON_FOOTNOTE_AFTER_PRICE,
  TOOL_COMPARISON_FOOTNOTE_BEFORE_PRICE,
  TOOL_COMPARISON_LEAD,
  TOOL_COMPARISON_ROWS,
} from "./tool-comparison";

// Paketens tal, dagens och tidigare, ägs av `credit-packages.ts` och visas på /priser.
const PACKAGE_NUMBERS = [...CREDIT_PACKAGES, ...PREVIOUS_CREDIT_PACKAGE_SIZES].flatMap((pkg) => [
  pkg.price,
  pkg.credits,
]);
const VOLATILE_PRICE_PATTERNS = [/\d+\s*kr\b/i, new RegExp(`\\b(?:${PACKAGE_NUMBERS.join("|")})\\b`)];

function flattenCopy(value: unknown): string {
  return JSON.stringify(value);
}

describe("industry landing copy", () => {
  it("covers every registered industry slug with unique lead, H2s and FAQ questions", () => {
    expect(Object.keys(INDUSTRY_COPY).sort()).toEqual([...SEO_INDUSTRY_SLUGS].sort());

    const leads = SEO_INDUSTRY_SLUGS.map((slug) => INDUSTRY_COPY[slug].lead);
    const faqs = SEO_INDUSTRY_SLUGS.flatMap((slug) => INDUSTRY_COPY[slug].faqs.map((faq) => faq.q));
    const needs = SEO_INDUSTRY_SLUGS.flatMap((slug) =>
      INDUSTRY_COPY[slug].needs.map((item) => item.title),
    );

    expect(new Set(leads).size).toBe(leads.length);
    expect(new Set(faqs).size).toBe(faqs.length);
    expect(new Set(needs).size).toBe(needs.length);

    for (const slug of SEO_INDUSTRY_SLUGS) {
      const copy = INDUSTRY_COPY[slug];
      expect(copy.lead.length).toBeGreaterThan(120);
      expect(copy.needs.length).toBeGreaterThanOrEqual(4);
      expect(copy.sections.length).toBeGreaterThanOrEqual(5);
      expect(copy.localTips.length).toBeGreaterThanOrEqual(3);
      expect(copy.faqs.length).toBeGreaterThanOrEqual(4);
    }
  });

  it("keeps industry and new comparison copy free of volatile package prices", () => {
    const blob = `${flattenCopy(INDUSTRY_COPY)}\n${flattenCopy(COMPARISON_COPY)}\n${flattenCopy({
      TOOL_COMPARISON_LEAD,
      TOOL_COMPARISON_FOOTNOTE_BEFORE_PRICE,
      TOOL_COMPARISON_FOOTNOTE_AFTER_PRICE,
      TOOL_COMPARISON_ROWS,
    })}`;
    for (const pattern of VOLATILE_PRICE_PATTERNS) {
      expect(blob).not.toMatch(pattern);
    }
  });
});
