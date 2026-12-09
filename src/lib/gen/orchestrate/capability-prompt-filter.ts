/**
 * Prompt-driven dossier capability filtering (F2 integration-mute, carousel/3D
 * gates, dependency dedup) — moved verbatim from `src/lib/gen/orchestrate.ts`
 * (structural split, no behavior change).
 */
import { CAPABILITY_VOCABULARY } from "@/lib/builder/follow-up-capability-vocabulary";
import { explicitlyRequests3D } from "../capability-inference";
import {
  normalizeDossierCapabilityIds,
  getF2MutedIntegrationCapabilities,
  normalizeCapabilityId,
} from "../dossiers";
import type { BuildSpec } from "../build-spec";

const CAROUSEL_PATTERNS = CAPABILITY_VOCABULARY.find(({ capability }) => capability === "carousel")?.patterns ?? [];

/** Same Unicode-safe word source as the vocabulary, so the gate cannot drift. */
function explicitlyRequestsCarousel(prompt: string): boolean {
  return CAROUSEL_PATTERNS.some((pattern) => pattern.test(prompt));
}

export interface DossierCapabilityPromptFilterResult {
  /** Capabilities that survive the filter and reach dossier selection. */
  capabilities: string[];
  /**
   * Capabilities dropped by the F2 integration-mute specifically (NOT the
   * carousel/3D prompt gates or the money-flow dedup — those are "the user
   * never asked for this", while a mute is "the user asked, we defer it").
   *
   * Spår 01 steg 2-3: the F2 contract renders a counter-instruction from this
   * list (build the surface, never the route), and the builder surfaces the
   * same list to the user with the shared `planned` wording
   * (`describeDossierStatus`) instead of letting the mute be silent.
   */
  mutedCapabilities: string[];
}

export function filterDossierCapabilitiesForPrompt(params: {
  capabilities: string[];
  prompt: string;
  stage: BuildSpec["stage"];
}): string[] {
  return filterDossierCapabilitiesForPromptWithMutes(params).capabilities;
}

export function filterDossierCapabilitiesForPromptWithMutes(params: {
  capabilities: string[];
  /** The user selected these registry-backed capabilities directly. */
  explicitCapabilities?: string[];
  /**
   * B6 (2026-12-08): the planner's interpretation exists, so `explicitCapabilities`
   * already carries its catalog choice. Carousel and 3D then pass only on that
   * choice or on `presentCapabilities`; a word in the prompt no longer opens them.
   */
  plannerOwnsIntent?: boolean;
  /** Capabilities whose dossier files the current version already carries. */
  presentCapabilities?: string[];
  prompt: string;
  stage: BuildSpec["stage"];
}): DossierCapabilityPromptFilterResult {
  const f2MutedIntegrationCapabilities = getF2MutedIntegrationCapabilities();
  const mutedCapabilities: string[] = [];
  // Alias-normalize BEFORE the mute check (test-sync finding 2026-07-22): a
  // legacy snapshot can still carry `supabase-auth`, which must hit the F2
  // mute as `auth` — checking the raw id would let the legacy alias bypass
  // the mute and survive into an F2 round. Dedupe keeps order.
  const seenNormalized = new Set<string>();
  const normalizedCapabilities: string[] = [];
  for (const raw of params.capabilities) {
    const capability = normalizeCapabilityId(raw);
    if (seenNormalized.has(capability)) continue;
    seenNormalized.add(capability);
    normalizedCapabilities.push(capability);
  }
  const filtered = normalizedCapabilities.filter((capability) => {
    // F2 integration-mute. Note: `contact-form` (resend) and
    // `newsletter-subscribe` (mailchimp) are covered by the derived set via
    // the server-file rule in `dossierRequiresF3` — the former per-prompt
    // escape hatch (`explicitlyRequestsContactDelivery`) is removed: it used
    // to inject the resend dossier into F2 whenever the prompt mentioned
    // sending email, contradicting the F2 SDK deny-list (`resend` is a
    // forbidden F2 import) so the guard stripped the import out of the
    // verbatim route and shipped a broken `/api/contact`. Email delivery is
    // now strictly F3; F2 renders the form as a visual mockup (see the F2
    // contract's Forms guidance in `session-contracts.ts`).
    if (
      params.stage !== "integrations" &&
      f2MutedIntegrationCapabilities.has(capability)
    ) {
      mutedCapabilities.push(capability);
      return false;
    }
    if (params.explicitCapabilities?.includes(capability)) return true;
    if (capability !== "carousel" && capability !== "visual-3d") return true;
    // `visual-3d` can arrive from the Deep-Brief LLM on "cinematic"/"immersive"/
    // "dramatic" prompts that never asked for 3D, which produced WebGL heroes
    // that crashed with THREE.WebGLRenderer context-loss + CSP unsafe-eval.
    // With an interpretation only the planner's choice (above) or a capability
    // the version already carries passes, so a topic word such as
    // "3D-skrivare" cannot open a scene. Without one the literal word decides.
    if (params.plannerOwnsIntent) return params.presentCapabilities?.includes(capability) === true;
    return capability === "carousel"
      ? explicitlyRequestsCarousel(params.prompt)
      : explicitlyRequests3D(params.prompt);
  });

  // `physics-3d` depends on the same Three.js shell/deps that `visual-3d`
  // provides. If visual-3d was gated out (the prompt never asked for 3D) but the
  // Deep-Brief still emitted physics-3d, drop physics-3d too — otherwise we ship
  // a physics dossier with no 3D renderer (dependency collision / dead WebGL). #198
  let result = filtered;
  if (result.includes("physics-3d") && !result.includes("visual-3d")) {
    result = result.filter((capability) => capability !== "physics-3d");
  }
  // Shared alias-normalization + order-preserving dedupe keeps prompt and
  // selection in lockstep. It does not add implicit companion capabilities.
  result = normalizeDossierCapabilityIds(result);
  return { capabilities: result, mutedCapabilities };
}
