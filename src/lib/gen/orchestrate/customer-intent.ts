import type { CustomerIntent } from "@/lib/builder/customer-intent";
import type { CustomerDesignDecision } from "@/lib/builder/design-plan";
import { CHECKOUT_FLOW_TERMS, CLAUSE_BOUNDARY_RE, hasFullyNegatedEcommerceIntent, isCapabilityNegated, isTermFullyNegated } from "@/lib/builder/prompt-negation";
import { uWordRegex } from "@/lib/utils/unicode-word-boundary";
import { inferCapabilities, type InferredCapabilities } from "../capability-inference";
import { INFERRED_CAPABILITY_DOSSIER_BRIDGE } from "../capability-dossier-bridge";
import { getDossiersByCapability, getDossierById, normalizeCapabilityId } from "../dossiers";
import type { ShadcnUiRecipe } from "../data/shadcn-ui-recipes";

const inferredFlags = {
  booking: "needsCalendar",
  ecommerce: "needsEcommerce",
  motion: "needsMotion",
  "scroll-parallax": "needsParallax",
  "pointer-parallax": "needsParallax",
  "dashboard-charts": "needsCharts",
  "theme-toggle": "needsThemeToggle",
} as const;

const structuralCapabilities: Partial<Record<
  NonNullable<CustomerIntent["structuralEdits"]>[number]["kind"], readonly string[]
>> = {
  video: ["video-embed"],
  form: ["contact-form", "newsletter-subscribe"],
  "visual-3d": ["visual-3d", "physics-3d", "spatial-canvas"],
  map: ["map-display"],
};

/** An edit of existing JSX does not remove a capability across every route. */
export function resolveScopedStructuralCapabilities(intent: CustomerIntent | null): ReadonlySet<string> {
  const edits = intent?.structuralEdits ?? [];
  const scoped = new Set(edits.flatMap((edit) => structuralCapabilities[edit.kind] ?? []));
  for (const claim of intent?.excluded ?? []) {
    const capability = claim.capability && resolveCustomerCapabilityId(claim.capability);
    if (!capability || !scoped.has(capability)) continue;
    const quote = claim.evidence.normalize("NFC");
    const relatesToEdit = edits.some(({ evidence, kind }) => {
      const editQuote = evidence.normalize("NFC");
      return structuralCapabilities[kind]?.includes(capability) &&
        (quote.includes(editQuote) || editQuote.includes(quote));
    });
    if (!relatesToEdit) {
      scoped.delete(capability);
      if (capability === "visual-3d") scoped.delete("physics-3d");
    }
  }
  return scoped;
}

const VIDEO_PLAYER = uWordRegex(String.raw`videospelar(?:e|en|na)|video[-\s](?:players?|embeds?)|videoinbäddning(?:en)?|inbäddad[e]?\s+video(?:r)?|embedded\s+videos?|native-video-embed`);
const VIDEO_WHOLE_SITE = uWordRegex(String.raw`hela\s+(?:(?:den|vår|denna)\s+)?(?:webbplats(?:en)?|hemsid(?:an|a)|sajt(?:en)?)|på\s+alla\s+sidor|på\s+hela\s+webben|(?:whole|entire)\s+(?:website|site)|sitewide|every\s+page`);
const LOCAL_VIDEO_SCOPE = /(?:^|[\s("'`])\/[\p{L}\p{N}][\p{L}\p{N}/_-]*|(?<!\p{L})(?:på|i|från|in|on|from)\s+(?:(?:den|the|our|vår)\s+)?(?:startsidan|hemsidans|sidhuvud(?:et)?|sidfot(?:en)?|footer|header|hero(?:n|sektion(?:en)?)?|home\s?page|[\p{L}-]*(?:sidan|delen|sektionen|blocket)|[\p{L}-]+\s+(?:page|section|block))(?!\p{L})/iu;

export function readGlobalVideoExclusion(prompt: string): CustomerDesignDecision | null {
  const clause = prompt.split(CLAUSE_BOUNDARY_RE).map((text) => text.trim()).find((text) =>
    (VIDEO_WHOLE_SITE.test(text) && isCapabilityNegated(text, "video-embed")) ||
    (isTermFullyNegated(text, VIDEO_PLAYER) && !LOCAL_VIDEO_SCOPE.test(text)));
  if (!clause || clause.length > 500) return null;
  return { action: "remove", aspect: "section", section: "videospelare", route: null, direction: null,
    description: "Lämna hela webbplatsen utan videospelare.", evidence: clause };
}

export function isGlobalVideoExclusion(decision: CustomerDesignDecision) {
  return decision.action === "remove" && decision.aspect === "section" && decision.route === null &&
    Boolean(readGlobalVideoExclusion(decision.evidence));
}

/** Conservative guard for literal exclusions when the model is unavailable. */
export function detectLiteralCustomerExclusions(prompt: string): string[] {
  return [
    ...(hasFullyNegatedEcommerceIntent(prompt) ? ["ecommerce"] : []),
    ...(isTermFullyNegated(prompt, CHECKOUT_FLOW_TERMS) ? ["payments"] : []),
    ...(readGlobalVideoExclusion(prompt) ? ["video-embed"] : []),
    ...(isTermFullyNegated(prompt, /\b(?:onlinebokning|tidsbokning|bokning(?:sfunktion(?:en)?)?|booking|reservations?)\b/i) ? ["booking"] : []),
    ...(isTermFullyNegated(prompt, /\b(?:kontaktformulär(?:et)?|formulär(?:et)?|contact form|forms?)\b/iu) ? ["contact-form"] : []),
    ...(isTermFullyNegated(prompt, /(?:påhittad[e]?|fabricerad[e]?|fabricated|invented|made-up)\s+(?:omdömen|recensioner|testimonials|reviews)/iu) ? ["fabricated-testimonials"] : []),
  ];
}

export function suppressCustomerCapabilityFlags(
  capabilities: InferredCapabilities,
  exclusions: readonly string[],
): InferredCapabilities {
  const resolved = { ...capabilities };
  for (const [id, flag] of Object.entries(inferredFlags)) {
    if (exclusions.includes(id)) resolved[flag] = false;
  }
  return resolved;
}

export function resolveCustomerCapabilityId(value: string | null): string | null {
  if (!value) return null;
  const slug = normalizeCapabilityId(value.trim().toLowerCase());
  return getDossierById(slug)?.capability ??
    (Object.hasOwn(inferredFlags, slug) ||
      slug === "fabricated-testimonials" ||
      slug === "testimonials-section" ||
      getDossiersByCapability(slug).length > 0
      ? slug
      : null);
}

export function resolveCustomerIntentSignals(intent: CustomerIntent) {
  const requested = intent.requested.flatMap(({ capability }) => resolveCustomerCapabilityId(capability) ?? []);
  const referencedDossiers = intent.references
    .filter(({ kind }) => kind === "dossier")
    .flatMap(({ name }) => getDossierById(name.trim().toLowerCase()) ?? []);
  const requestedIds = new Set([...requested, ...referencedDossiers.map(({ capability }) => capability)]);
  const excludedIds = new Set(intent.excluded.flatMap(({ capability }) => resolveCustomerCapabilityId(capability) ?? []));
  // Keep the conservative outcome if the model emits conflicting claims for
  // one order. Later orders can supersede an inherited exclusion explicitly.
  for (const id of excludedIds) requestedIds.delete(id);
  if (excludedIds.has("ecommerce") && !requestedIds.has("payments")) excludedIds.add("payments");
  if (excludedIds.has("visual-3d")) excludedIds.add("physics-3d");
  if (requestedIds.has("physics-3d") && !excludedIds.has("visual-3d")) requestedIds.add("visual-3d");
  for (const id of excludedIds) requestedIds.delete(id);

  const searchPrompt = [
    ...intent.requested
      .filter(({ capability }) => !excludedIds.has(resolveCustomerCapabilityId(capability) ?? ""))
      .map(({ description }) => description),
    ...intent.references.map(({ name }) => name),
  ].join("\n");

  // Keyword enrichment is scoped to the model's positive interpretation.
  // Never run it on the topic, discarded requirements, or generated brief.
  const capabilities = inferCapabilities(searchPrompt);
  for (const { flag, dossierCapabilities } of INFERRED_CAPABILITY_DOSSIER_BRIDGE) {
    capabilities[flag] = dossierCapabilities.some((id) => requestedIds.has(id));
  }
  for (const [id, flag] of Object.entries(inferredFlags)) {
    if (requestedIds.has(id)) capabilities[flag] = true;
    if (excludedIds.has(id)) capabilities[flag] = false;
  }
  return { capabilities, requestedIds, excludedIds, referencedDossiers, searchPrompt };
}

export function filterRecipesForCustomerExclusions(
  recipes: ShadcnUiRecipe[],
  excluded: ReadonlySet<string>,
): ShadcnUiRecipe[] {
  return recipes.filter(({ name, dependencies = [], registryDependencies = [] }) => {
    const words = [name, ...dependencies, ...registryDependencies].join(" ");
    if (excluded.has("contact-form") && /\b(forms?|inputs?|fields?|textarea|react-hook-form)\b/i.test(words)) return false;
    if (excluded.has("testimonials-section") && /\b(testimonials?|reviews?)\b/i.test(words)) return false;
    if (excluded.has("booking") && /\b(bookings?|reservations?|appointments?)\b/i.test(words)) return false;
    if (excluded.has("ecommerce") && /\b(ecommerce|e-commerce|cart|checkout|storefront)\b/i.test(words)) return false;
    if (excluded.has("payments") && CHECKOUT_FLOW_TERMS.test(words)) return false;
    return true;
  });
}
