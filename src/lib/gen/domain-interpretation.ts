/**
 * Branschen ur tolkningen (plan docs/plans/active/
 * 2026-12-08-tolkning-i-stallet-for-ord §4 rad 12, PR-7). Point:
 * `domainInference` in `config/ai_models/manifest.json` `matching`.
 *
 * - `keyword` (default): `inferDomain(prompt)` keeps steering the variant
 *   score and is the guidance fallback when the brief has no profile.
 * - `shadow`: the same, and the difference to the brief's `domainProfile` is
 *   logged as `[interpretation] diff` once per generation (profile ids).
 *   Motion and season log their own `domainInference` diff on the first
 *   build (`motion:`/`season:` ids, guidance-resolvers.ts); count them apart.
 * - `interpretation`: the brief's `domainProfile` is the industry everywhere;
 *   without one it is `general`. No word list chooses an industry.
 */
import { getInterpretationMode, type InterpretationMode } from "@/lib/ai-models/load-manifest";
import { inferDomain, isDomainProfile, type DomainProfile } from "@/lib/builder/domain-inference";
import { logInterpretationShadowDiff, type InterpretationDiff } from "./orchestrate/interpretation-shadow";

type ModeReader = (point: "domainInference") => InterpretationMode;

/** The brief's industry, when it is a canonical profile. */
export function readBriefDomainProfile(brief: unknown): DomainProfile | null {
  const value = brief && typeof brief === "object" ? (brief as { domainProfile?: unknown }).domainProfile : null;
  return typeof value === "string" && isDomainProfile(value) ? value : null;
}

/**
 * The industry the variant picker scores with: the brief's in
 * `interpretation`, otherwise `undefined` so the picker infers it from the
 * prompt as today.
 */
export function interpretedDomainForVariant(
  brief: unknown,
  deps: { mode?: ModeReader } = {},
): DomainProfile | undefined {
  return (deps.mode ?? getInterpretationMode)("domainInference") === "interpretation"
    ? readBriefDomainProfile(brief) ?? "general"
    : undefined;
}

/**
 * Shadow for `domainInference`: today's word inference (what the variant
 * score and the guidance fallback read) next to the brief's profile. Profile
 * slugs only, never customer text.
 */
export function logDomainInterpretationShadow(
  input: { prompt: string; brief: unknown },
  deps: Parameters<typeof logInterpretationShadowDiff>[1] = {},
): InterpretationDiff | null {
  if ((deps.mode ?? getInterpretationMode)("domainInference") !== "shadow") return null;
  try {
    const briefDomain = readBriefDomainProfile(input.brief);
    return logInterpretationShadowDiff({
      point: "domainInference",
      source: briefDomain ? "brief" : "fallback",
      keyword: [inferDomain(input.prompt)],
      interpretation: [briefDomain ?? "general"],
    }, deps);
  } catch (error) {
    console.warn("[interpretation] domain shadow skipped:", error instanceof Error ? error.name : "unknown");
    return null;
  }
}
