/**
 * Vilken nivå en manuell reparation körs och förhandskollas på.
 *
 * Fixern kör chattens nivå (som en ändring), eller reservnivån när en sparad
 * Claude-nivå saknar nyckel. Saldots förhandskoll följer modellen fixern kör,
 * inte nivån i sig: kör fixern samma modell som Mellans fixer (Låg, Mellan och
 * Hög kör Sol) gäller Mellans startkrav, som före #2017. Annars gäller den egna
 * nivåns krav (Extra hög, Super, dolda Anthropic). Förhandskollen och fixern
 * hämtar båda sitt beslut här, så de kan inte glida isär.
 */
import {
  type CanonicalModelId,
  LEGACY_FALLBACK_MODEL_ID,
  type OwnModelId,
  resolveChatModelTier,
} from "./catalog";
import { resolvePhaseModel } from "./phase-routing";
import { resolveAvailableModelTier } from "./tier-availability";

export type RepairTierPlan = {
  /** Nivån fixern körs på. */
  fixerTier: CanonicalModelId;
  /** Modellen fixern kör. */
  fixerModel: OwnModelId;
  /** Nivån saldots förhandskoll prissätts på. */
  preflightTier: CanonicalModelId;
};

export function resolveRepairTierPlan(
  chat: Parameters<typeof resolveChatModelTier>[0],
): RepairTierPlan {
  const fixerTier = resolveAvailableModelTier(resolveChatModelTier(chat) ?? LEGACY_FALLBACK_MODEL_ID).tier;
  const fixerModel = resolvePhaseModel(fixerTier, "fixer").modelId;
  const sharesFallbackFixer = fixerModel === resolvePhaseModel(LEGACY_FALLBACK_MODEL_ID, "fixer").modelId;
  return {
    fixerTier,
    fixerModel,
    preflightTier: sharesFallbackFixer ? LEGACY_FALLBACK_MODEL_ID : fixerTier,
  };
}
