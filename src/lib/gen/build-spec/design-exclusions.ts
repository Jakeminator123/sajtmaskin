import { isTermFullyNegated } from "@/lib/builder/prompt-negation";

// Presentation vocabulary includes a restaurant's "Boka bord" CTA, even
// though that wording alone is not a request for an appointment provider.
const BOOKING_DIRECTION = /(?<![\p{L}\p{N}])(?:boka|(?:online|tids|bords)?bokning(?:ar(?:na)?|en|s(?:formulär(?:et)?|knapp(?:en)?|kalender(?:n)?|sida(?:n)?|system(?:et)?|flöde(?:t)?|funktion(?:en)?))?|reservera|reservations?|reservations?form|reserve|bookings?|appointments?|book\s+(?:now|online|a(?:n)?\s+(?:table|room|appointment)|your\s+\w+)|cal\.com)(?![\p{L}\p{N}])/iu;

export function proposesBooking(value: unknown): boolean {
  return typeof value === "string" && BOOKING_DIRECTION.test(value) && !isTermFullyNegated(value, BOOKING_DIRECTION);
}

export function projectBookingFreeBrief(brief: Record<string, unknown> | null, excluded: readonly string[]) {
  if (!brief || !excluded.includes("booking")) return brief;
  const kept = (value: unknown) => Array.isArray(value) ? value.filter((line) => !proposesBooking(line)) : value;
  const projected = { ...brief };
  if (proposesBooking(brief.primaryCallToAction)) delete projected.primaryCallToAction;
  if (Array.isArray(brief.mustHave)) projected.mustHave = kept(brief.mustHave);
  if (Array.isArray(brief.pages)) {
    projected.pages = brief.pages.map((page) => {
      if (!page || typeof page !== "object") return page;
      return {
        ...page,
        ...(proposesBooking(page.purpose) && { purpose: undefined }),
        ...(Array.isArray(page.sections) && { sections: page.sections.flatMap((section: { heading?: string; type?: string; bullets?: unknown[] } | null) => {
          if (!section || proposesBooking(section.heading) || proposesBooking(section.type)) return [];
          return [{ ...section, ...(section.bullets && { bullets: kept(section.bullets) }) }];
        }) }),
      };
    });
  }
  return projected;
}
