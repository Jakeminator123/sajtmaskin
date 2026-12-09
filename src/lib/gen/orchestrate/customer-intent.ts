import type { CustomerIntent } from "@/lib/builder/customer-intent";
import type { CustomerDesignDecision } from "@/lib/builder/design-plan";
import { CHECKOUT_FLOW_TERMS, CLAUSE_BOUNDARY_RE, hasFullyNegatedEcommerceIntent, isCapabilityNegated, isTermFullyNegated } from "@/lib/builder/prompt-negation";
import { uWordRegex } from "@/lib/utils/unicode-word-boundary";
import { inferCapabilities, type InferredCapabilities } from "../capability-inference";
import { INFERRED_CAPABILITY_DOSSIER_BRIDGE } from "../capability-dossier-bridge";
import { getDossierById, normalizeCapabilityId } from "../dossiers";
import { isCustomerCapabilityId } from "@/lib/builder/customer-intent-capabilities";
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
    ...(isTermFullyNegated(prompt, /(?<![\p{L}\p{N}_])(?:(?:kontakt|offert|förfrågnings|intresse|anmälnings)?formulär(?:et)?|offertförfrågan|contact form|forms?)(?![\p{L}\p{N}_])/iu) ? ["contact-form"] : []),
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
  return getDossierById(slug)?.capability ?? (isCustomerCapabilityId(slug) ? slug : null);
}

interface KeywordCapabilityDetection {
  capabilities: readonly { capability: string; matchedKeywords: readonly string[] }[];
  referencesExistingCapability: boolean;
}

/**
 * Vocabulary hits in the customer's OWN text that may add a capability the
 * grounded interpretation missed. The interpretation still owns exclusions
 * (applied in {@link resolveCustomerIntentSignals}); here we drop hits the model
 * grounded as the subject or as something to preserve, edits of an existing
 * instance, and modifications of an existing capability.
 */
export function resolveKeywordCapabilityCandidates(
  intent: CustomerIntent,
  detection: KeywordCapabilityDetection,
  prompt: string,
): string[] {
  if (detection.referencesExistingCapability) return [];
  const structural = new Set((intent.structuralEdits ?? []).flatMap(({ kind }) => structuralCapabilities[kind] ?? []));
  let outsideTopic = prompt.normalize("NFC").toLowerCase();
  for (const { evidence } of [...(intent.subject ? [intent.subject] : []), ...intent.preserve]) {
    outsideTopic = outsideTopic.split(evidence.normalize("NFC").toLowerCase()).join(" \n ");
  }
  return detection.capabilities
    .filter(({ capability, matchedKeywords }) => !structural.has(capability) &&
      matchedKeywords.some((keyword) => outsideTopic.includes(keyword.normalize("NFC").toLowerCase())))
    .map(({ capability }) => capability);
}

/**
 * Kräver kundens egna, förankrade ord: 3D-skalet och dess fysik (WebGL-krascher)
 * och bokning, som bygger Cal.com-blocket direkt i designläget och behöver
 * kundens egen bokningslänk (ägarbeslut 2026-12-08, katalogval för Alina).
 */
const AGENT_UNGROUNDED_CAPABILITIES: ReadonlySet<string> = new Set([
  "visual-3d", "physics-3d", "spatial-canvas", "booking",
]);

/**
 * B3: Alinas katalogval (`start_build.references.capabilities`). Bara id:n
 * som katalogen känner, inget kunden bokstavligen valt bort, aldrig 3D eller
 * bokning (kräver kundens egna ord) och ett spel bara när kunden beställt ett.
 */
export function resolveAgentCapabilityCandidates(
  ids: readonly string[] | undefined,
  context: { literalCustomerExclusions: readonly string[]; orderedGame: boolean },
): string[] {
  return [...new Set((ids ?? []).flatMap((value) => resolveCustomerCapabilityId(value) ?? []))]
    .filter((id) => !context.literalCustomerExclusions.includes(id) &&
      !AGENT_UNGROUNDED_CAPABILITIES.has(id) && (id !== "interactive-game" || context.orderedGame));
}

export function resolveCustomerIntentSignals(intent: CustomerIntent, keywordCapabilityIds: readonly string[] = []) {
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
  // An explicit "no" from the interpretation always beats a keyword hit.
  const keywordAddedIds = new Set(keywordCapabilityIds.flatMap((value) => {
    const id = resolveCustomerCapabilityId(value);
    return id && !requestedIds.has(id) && !excludedIds.has(id) ? [id] : [];
  }));
  const positiveIds = new Set([...requestedIds, ...keywordAddedIds]);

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
    capabilities[flag] = dossierCapabilities.some((id) => positiveIds.has(id));
  }
  // H05: the interpretation owns contact-form; the keyword gate only narrows
  // the fallback path, so a requested form is never skipped by the bridge.
  capabilities.needsContactForm = positiveIds.has("contact-form");
  for (const [id, flag] of Object.entries(inferredFlags)) {
    if (positiveIds.has(id)) capabilities[flag] = true;
    if (excludedIds.has(id)) capabilities[flag] = false;
  }
  return { capabilities, requestedIds, keywordAddedIds, excludedIds, referencedDossiers, searchPrompt };
}

/**
 * PR-4 (plan 2026-12-08 §5.1): the same signals as
 * {@link resolveCustomerIntentSignals}, but the validated interpretation is the
 * only source of capability ids. Nothing is added from the customer's words
 * (`keywordAddedIds` stays empty), a provider comes from the claim, and an
 * exclusion that only edits one structural instance does not remove the
 * capability site-wide. Flags without a dossier (motion, charts, …) are still
 * read from the model's own descriptions of the selected claims.
 */
export function resolveInterpretationSignals(
  decision: { add: readonly string[]; modify: readonly string[]; remove: readonly string[]; providers: Record<string, string> },
  intent: CustomerIntent | null,
  { scopedStructural = new Set<string>(), literalExclusions = [] }: {
    scopedStructural?: ReadonlySet<string>;
    literalExclusions?: readonly string[];
  } = {},
) {
  const excludedIds = new Set(decision.remove.filter((id) => !scopedStructural.has(id)));
  for (const id of literalExclusions) excludedIds.add(id);
  const requestedIds = new Set([...decision.add, ...decision.modify].filter((id) => !excludedIds.has(id)));
  const referencedDossiers = Object.entries(decision.providers)
    .flatMap(([capability, id]) => requestedIds.has(capability) ? getDossierById(id) ?? [] : []);
  const searchPrompt = [
    ...(intent?.requested ?? [])
      .filter(({ capability }) => {
        const id = resolveCustomerCapabilityId(capability);
        return id ? requestedIds.has(id) : true;
      })
      .map(({ description }) => description),
    ...(intent?.references ?? []).map(({ name }) => name),
  ].join("\n");
  const capabilities = inferCapabilities(searchPrompt);
  for (const { flag, dossierCapabilities } of INFERRED_CAPABILITY_DOSSIER_BRIDGE) {
    capabilities[flag] = dossierCapabilities.some((id) => requestedIds.has(id));
  }
  capabilities.needsContactForm = requestedIds.has("contact-form");
  for (const [id, flag] of Object.entries(inferredFlags)) {
    if (requestedIds.has(id)) capabilities[flag] = true;
    if (excludedIds.has(id)) capabilities[flag] = false;
  }
  return {
    capabilities,
    requestedIds,
    keywordAddedIds: new Set<string>(),
    excludedIds,
    referencedDossiers,
    searchPrompt,
  };
}

/**
 * B6 (2026-12-08): whether a follow-up asks for new UI, read from the
 * planner's interpretation instead of an add-verb in the customer's text. A
 * catalog capability, a named component or library, or a replacement with a
 * destination counts. A request outside the catalog (a team section, a new
 * block) counts unless the edit is local layout, so small visual tweaks keep
 * their existing sections.
 */
export function plannerRequestsNewUi(
  intent: CustomerIntent,
  signals: Pick<ReturnType<typeof resolveCustomerIntentSignals>, "requestedIds" | "keywordAddedIds">,
  { localLayout }: { localLayout: boolean },
): boolean {
  if (signals.requestedIds.size > 0 || signals.keywordAddedIds.size > 0) return true;
  if (intent.references.some(({ kind }) => kind === "component" || kind === "library")) return true;
  if ((intent.structuralEdits ?? []).some(({ action, destination }) => action === "replace" && destination !== null)) {
    return true;
  }
  return !localLayout && intent.requested.some(({ capability }) => !resolveCustomerCapabilityId(capability));
}

export function filterRecipesForCustomerExclusions<T extends Pick<ShadcnUiRecipe, "name" | "dependencies" | "registryDependencies">>(
  recipes: T[],
  excluded: ReadonlySet<string>,
): T[] {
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
