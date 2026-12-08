import {
  canonicalizeModelId,
  canonicalModelIdToOwnModelId,
  LEGACY_FALLBACK_MODEL_ID,
  type CanonicalModelId,
  type OwnModelId,
} from "@/lib/models/catalog";
import { resolveAvailableModelTier } from "@/lib/models/tier-availability";
import { warnLog } from "@/lib/utils/debug";

/** A requested tier that cannot run here (Claude without a key) runs its fallback tier. */
function availableSelection(tier: CanonicalModelId): {
  modelId: CanonicalModelId;
  modelTier: CanonicalModelId;
} {
  const available = resolveAvailableModelTier(tier);
  if (available.fellBackFrom) {
    warnLog("build", "Model tier unavailable in this environment", {
      requestedModelTier: available.fellBackFrom,
      resolvedTo: available.tier,
      reason: "ANTHROPIC_API_KEY missing",
    });
  }
  return { modelId: available.tier, modelTier: available.tier };
}

/**
 * Resolve a request's model selection to the builder's canonical tier.
 */
export function resolveModelSelection(params: {
  requestedModelId?: string | null;
  requestedModelTier?: string | null;
  fallbackTier?: CanonicalModelId;
}): {
  modelId: CanonicalModelId;
  modelTier: CanonicalModelId;
} {
  const fromId = canonicalizeModelId(params.requestedModelId);
  if (fromId) return availableSelection(fromId);

  const fromTier = canonicalizeModelId(params.requestedModelTier);
  if (fromTier) return availableSelection(fromTier);

  const fallback = params.fallbackTier ?? LEGACY_FALLBACK_MODEL_ID;
  const resolved = canonicalizeModelId(fallback) ?? LEGACY_FALLBACK_MODEL_ID;

  if (params.requestedModelId || params.requestedModelTier) {
    warnLog("build", "Model fallback occurred", {
      requestedModelId: params.requestedModelId ?? null,
      requestedModelTier: params.requestedModelTier ?? null,
      resolvedTo: resolved,
    });
  }

  return availableSelection(resolved);
}

/**
 * Resolve the concrete provider model ID for generation.
 */
export function resolveEngineModelId(
  resolvedTier: CanonicalModelId,
): OwnModelId {
  return canonicalModelIdToOwnModelId(resolvedTier);
}
