/**
 * Företagsuppgifter as Deep Brief planning context (H15).
 *
 * The customer can state phone, e-mail, address and opening hours in the
 * wizard before the first build; they are saved to `project_data.meta.business`
 * (the same store as the portal) and the brief reads them from there. Only the
 * fields the customer filled in are listed, verbatim, and labelled as confirmed
 * so the brief can link to them instead of leaving contact details open.
 *
 * Codegen gets the same facts through its own Business Facts block
 * (`src/lib/gen/system-prompt/sections/business-facts.ts`).
 */
import {
  formatAddressLine,
  formatOpeningHoursLines,
  hasBusinessFacts,
  type BusinessFactsPersisted,
} from "@/lib/projects/business-facts-schema";

export const BRIEF_BUSINESS_FACTS_HEADING =
  "CONFIRMED BUSINESS FACTS (entered by the customer; use exactly as written):";

/** `null` when the customer stated nothing, so the brief input stays unchanged. */
export function formatBusinessFactsForBrief(
  facts: BusinessFactsPersisted | null | undefined,
): string | null {
  if (!facts || !hasBusinessFacts(facts)) return null;
  const { phone, email, orgNumber, address } = facts.contact;
  const addressLine = formatAddressLine(address);
  const hourLines = formatOpeningHoursLines(facts.hours);
  const lines = [BRIEF_BUSINESS_FACTS_HEADING];
  if (phone) lines.push(`- Phone: ${phone}`);
  if (email) lines.push(`- E-mail: ${email}`);
  if (addressLine) lines.push(`- Address: ${addressLine}`);
  if (hourLines.length > 0) lines.push(`- Opening hours: ${hourLines.join("; ")}`);
  if (orgNumber) lines.push(`- Org.nr: ${orgNumber}`);
  lines.push(
    "Use only these for contact details and opening hours. Any detail not listed here is unknown: leave it out, never invent or complete it.",
  );
  return lines.join("\n");
}

/**
 * Cache identity for a brief that read the facts. Without facts it adds
 * nothing, so an order without facts keeps its earlier key (`brief:v1:`).
 */
export function briefBusinessFactsCacheExtras(
  facts: BusinessFactsPersisted | null | undefined,
): Record<string, string> {
  const block = formatBusinessFactsForBrief(facts);
  return block ? { businessFacts: block } : {};
}
