import type { CustomerIntent } from "@/lib/builder/customer-intent";
import { hasFullyNegatedEcommerceIntent, isTermFullyNegated } from "@/lib/builder/prompt-negation";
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

/** Conservative guard for literal exclusions when the model is unavailable. */
export function detectLiteralCustomerExclusions(prompt: string): string[] {
  return [
    ...(hasFullyNegatedEcommerceIntent(prompt) ? ["ecommerce"] : []),
    ...(isTermFullyNegated(prompt, /\b(?:onlinebokning|tidsbokning|bokning|booking|reservations?)\b/i) ? ["booking"] : []),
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
    return true;
  });
}
