/**
 * Vilka byggnivåer går att köra i den här miljön?
 *
 * Nivåer vars byggmodell är en Claude-modell (Extra hög · Opus, Super och den
 * dolda Anthropic-nivån) kräver `ANTHROPIC_API_KEY`. Saknas nyckeln döljer
 * byggaren Super, gråar ut Opus-valet på Extra hög och servern kör i stället
 * reservnivån nedan, så ett bygge aldrig kraschar på en saknad nyckel.
 *
 * `env`-parametern läses bara på servern; klienten får listan via
 * `ModelTierAvailabilityProvider` och anropar bara de rena hjälparna.
 */
import {
  CANONICAL_MODEL_IDS,
  LEGACY_FALLBACK_MODEL_ID,
  canonicalModelIdToOwnModelId,
  type CanonicalModelId,
} from "./catalog";

type EnvLike = Record<string, string | undefined>;

/** Kundtext när Claude-nivåerna saknas i miljön. */
export const CLAUDE_TIERS_UNAVAILABLE_REASON =
  "Claude-modellerna (Opus och Fable) är inte aktiverade i den här miljön.";

/** Närmaste nivå utan Claude, per Claude-nivå. Extra hög · Astra finns alltid. */
const UNAVAILABLE_TIER_FALLBACK: Partial<Record<CanonicalModelId, CanonicalModelId>> = {
  super: "ultra",
  "ultra-opus": "ultra",
};

/** Går nivåns byggmodell mot Anthropic (med env-overrides)? */
export function tierRequiresAnthropic(tier: CanonicalModelId): boolean {
  return canonicalModelIdToOwnModelId(tier).startsWith("claude-");
}

export function isAnthropicConfigured(env: EnvLike = process.env): boolean {
  return Boolean(env.ANTHROPIC_API_KEY?.trim());
}

/** Nivåerna som inte kan köras här. Tom lista när Claude-nyckeln finns. */
export function getUnavailableModelTiers(env: EnvLike = process.env): CanonicalModelId[] {
  if (isAnthropicConfigured(env)) return [];
  return CANONICAL_MODEL_IDS.filter(tierRequiresAnthropic);
}

/** Nivån som körs i stället för en nivå som saknas i miljön. */
export function fallbackForUnavailableTier(tier: CanonicalModelId): CanonicalModelId {
  return UNAVAILABLE_TIER_FALLBACK[tier] ?? LEGACY_FALLBACK_MODEL_ID;
}

/**
 * Serverns val: den begärda nivån om den går att köra, annars reservnivån.
 * `fellBackFrom` är den begärda nivån när reserven användes.
 */
export function resolveAvailableModelTier(
  tier: CanonicalModelId,
  env: EnvLike = process.env,
): { tier: CanonicalModelId; fellBackFrom: CanonicalModelId | null } {
  if (isAnthropicConfigured(env) || !tierRequiresAnthropic(tier)) {
    return { tier, fellBackFrom: null };
  }
  return { tier: fallbackForUnavailableTier(tier), fellBackFrom: tier };
}
