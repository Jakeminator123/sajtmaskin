import { isTermFullyNegated } from "@/lib/builder/prompt-negation";
import { withoutEmailLiterals } from "@/lib/builder/customer-contact-order";
import type { CustomerDesignDecision } from "@/lib/builder/design-plan";
import { isHostedBookingSection } from "../route-plan/planning-helpers";

// Presentation vocabulary includes a restaurant's "Boka bord" CTA, even
// though that wording alone is not a request for an appointment provider.
const BOOKING_DIRECTION = /(?<![\p{L}\p{N}])(?:boka|(?:online|tids|bords)?bokning(?:ar(?:na)?|en|s(?:formulär(?:et)?|knapp(?:en)?|kalender(?:n)?|sida(?:n)?|system(?:et)?|flöde(?:t)?|funktion(?:en)?))?|reservera|reservations?|reservations?form|reserve|bookings?|appointments?|book\s+(?:now|online|a(?:n)?\s+(?:table|room|appointment)|your\s+\w+)|cal\.com)(?![\p{L}\p{N}])/iu;
// Mask only the phone action. A separate web booking instruction in the
// same field must still reach the exclusion filter.
const BOOK_ACTION = /(?<!\p{L})(?:(?:boka|reservera)(?:\s+(?:bord|tid|rum))?|(?:book|reserve)(?:\s+(?:an?\s+)?(?:table|room|appointment))?)(?!\p{L})/iu;
const PHONE_CHANNEL = /(?:(?:via|per|på)\s+telefon(?:en)?|(?:by|via|over the)\s+phone)(?!\p{L})(?:\s*:?\s*\+?\d[\d ()–-]*\d)?/iu;
const BOOK_BY_PHONE = new RegExp(`${BOOK_ACTION.source}\\s+${PHONE_CHANNEL.source}`, "giu");

export function proposesBooking(value: unknown): boolean {
  if (typeof value !== "string") return false;
  if (projectBookingChannels(value) !== value) return true;
  const wording = withoutEmailLiterals(value).replace(BOOK_BY_PHONE, "");
  return BOOKING_DIRECTION.test(wording) && !isTermFullyNegated(wording, BOOKING_DIRECTION);
}

// In descriptions, booking may be the customer's business rather than a
// feature of this website. Instructions and CTA copy still need projection.
const DESCRIPTIVE_FIELDS = new Set(["oneSentencePitch", "tagline", "targetAudience", "name", "purpose", "metaDescription", "projectTitle", "siteName", "heading", "bullets"]);
const UI_INSTRUCTION = /(?<!\p{L})(?:knapp\p{L}*|cta|button|widget|(?:boknings|booking |reservation )form\p{L}*|lägg till|skapa|placera|implementera|visa|add|create|implement|show|display|place|enable)(?!\p{L})/iu;
const BOOKING_CONTROL_LABEL = /^(?:boknings(?:knapp(?:en)?|kalender(?:n)?|formulär(?:et)?)|(?:booking|reservation) (?:button|calendar|form)|cal\.com)[.!]?$/iu;
// In a pitch, recognize CTA copy both on its own and after an introductory
// label. A guest-facing promise can qualify the action ("kan enkelt boka").
const BOOKING_CTA = /(?:^|:\s*)[“”"«»']?(?:boka|reservera|book|reserve)(?:\s|[.!?]?$)/iu;
const VISITOR_BOOKING = /(?<!\p{L})(?:besökare|gäster|kunder|du|visitors|guests|customers|you)\s+(?:kan|ska|can|should)\s+(?:[\p{L}-]+\s+){0,4}(?:boka|reservera|book|reserve)(?!\p{L})/iu;
const BOOKING_VERB = /(?<!\p{L})(?:boka|reservera|book|reserve)(?!\p{L})/iu;
const WEB_DESTINATION = /(?<!\p{L})(?:på (?:webben|(?:vår |den här )?(?:webbplats(?:en)?|hemsida(?:n)?|sajt(?:en)?))|här på sidan|online|on (?:this|our|the) (?:website|site))(?!\p{L})/iu;
const JOIN_CHANNELS = /\s+(?:eller|or|och|and)\s+/iu;
const PHONE_THEN_WEB = new RegExp(`(${BOOK_BY_PHONE.source})${JOIN_CHANNELS.source}${WEB_DESTINATION.source}`, "giu");
const WEB_THEN_PHONE = new RegExp(`(${BOOK_ACTION.source})\\s+${WEB_DESTINATION.source}${JOIN_CHANNELS.source}(${PHONE_CHANNEL.source})`, "giu");

/** When the two channels share a booking verb, keep its telephone destination and number. */
export function projectBookingChannels(value: string) {
  return value.replace(PHONE_THEN_WEB, "$1").replace(WEB_THEN_PHONE, "$1 $2");
}
const EXTERNAL_CUSTOMER = /^(?:vår kund|våra kunder|our (?:clients?|customers?))(?!\p{L})|(?<!\p{L})(?:på|on) (?:kundens|kundernas|deras|their) (?:egen |egna |own )?(?:webbplats|hemsida|sajt|website|site)(?!\p{L})/iu;
const COPY_CLAUSES = /(?<=[.!?;])\s+|\n+|(?:\s+[–—-]\s+|,\s*|\s+(?:och|and|eller|or)\s+)(?=(?:boka|reservera|book|reserve|lägg till|skapa|placera|add|create|show)\s)/iu;
const OWNED_FIELDS = new Set(["brandName", "path", "avoid", "customerIntent", "requestedCapabilities", "designCompositions"]);

function isBookingInterfaceCopy(sentence: string) {
  if (UI_INSTRUCTION.test(sentence) || BOOKING_CTA.test(sentence) || BOOKING_CONTROL_LABEL.test(sentence)) return true;
  return !EXTERNAL_CUSTOMER.test(sentence) &&
    (VISITOR_BOOKING.test(sentence) || (BOOKING_VERB.test(sentence) && WEB_DESTINATION.test(sentence)));
}

function projectBookingFreeBrief(brief: Record<string, unknown> | null, excluded: readonly string[]) {
  if (!brief || !excluded.includes("booking")) return brief;

  function project(value: unknown, key: string): unknown {
    // The feature registry, route planner and composition resolver project
    // their own structured fields; "avoid" already negates its contents.
    if (OWNED_FIELDS.has(key)) return value;
    if (typeof value === "string") {
      const copy = projectBookingChannels(value);
      if (!proposesBooking(copy)) return copy;
      const keep = (sentence: string) => !proposesBooking(sentence) ||
        (DESCRIPTIVE_FIELDS.has(key) && !isBookingInterfaceCopy(sentence.trim()));
      const clauses = copy.split(COPY_CLAUSES);
      const kept = clauses.filter(keep);
      return kept.length === clauses.length ? copy : kept.join(" ") || undefined;
    }
    if (Array.isArray(value)) {
      return value.map((entry) => project(entry, key)).filter((entry) => entry !== undefined);
    }
    if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      const heading = typeof record.heading === "string" ? projectBookingChannels(record.heading) : "";
      if (key === "sections" && (proposesBooking(record.type) || isHostedBookingSection(record) ||
        (record.type === "cta" && proposesBooking(heading) && isBookingInterfaceCopy(heading.trim())))) return undefined;
      const projected = Object.fromEntries(Object.entries(record).flatMap(([field, entry]) => {
        const kept = project(entry, field);
        return kept === undefined ? [] : [[field, kept]];
      }));
      if (key === "pages" && record.name && !projected.name) {
        // A mixed page still needs a navigation label after its booking CTA is removed.
        const content = Array.isArray(projected.sections) && projected.sections.find(section =>
          section?.type !== "footer" && typeof section?.heading === "string" && section.heading.trim());
        const label = content?.heading || projected.purpose;
        if (typeof label === "string" && label.trim()) projected.name = label;
      }
      return projected;
    }
    return value;
  }
  return project(brief, "") as Record<string, unknown>;
}

export function imagesRemovedFrom(decisions: readonly CustomerDesignDecision[], route: "/" | null) {
  const choice = decisions.findLast(decision => decision.aspect === "imagery" && decision.action !== "preserve" &&
    !decision.section && (decision.route === null || decision.route === route));
  return choice?.action === "remove";
}

/** Project speculative brief values once for planning, codegen and stream metadata. */
export function projectDesignBrief(
  brief: Record<string, unknown> | null, excluded: readonly string[], decisions: readonly CustomerDesignDecision[],
) {
  let projected = projectBookingFreeBrief(brief, excluded);
  if (projected?.imagery && imagesRemovedFrom(decisions, null)) {
    projected = { ...projected, imagery: { needsImages: false } };
  }
  const visual = projected?.visualDirection;
  if (!visual || typeof visual !== "object" || !decisions.some(({ aspect }) =>
      aspect === "typography" || aspect === "palette")) return projected;
  const direction = { ...visual } as Record<string, unknown>;
  if (decisions.some(({ aspect }) => aspect === "typography")) delete direction.typography;
  if (decisions.some(({ aspect }) => aspect === "palette")) delete direction.colorPalette;
  return { ...projected, visualDirection: direction };
}
