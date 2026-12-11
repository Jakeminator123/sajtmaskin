import { getAiModelsManifest } from "@/lib/ai-models/load-manifest";
import { serviceTierPriceFactor } from "@/lib/billing/model-cost";
import {
  DEFAULT_OPENAI_SERVICE_TIER,
  parseOpenAIServiceTier,
  resolveOpenAIServiceTier,
  type OpenAIServiceTier,
} from "@/lib/openai/service-tier";

/** Invocations that have no service tier (OpenAI accepts it only on text calls). */
const UNTIERED_INVOCATIONS = new Set(["openai_embeddings_create", "openai_audio_transcriptions"]);

export type ServiceTierSource = "env" | "manifest" | "standard";

export type ServiceTierOverviewRow = {
  id: string;
  title: string;
  model: string | null;
  tier: OpenAIServiceTier;
  source: ServiceTierSource;
  /** Cost against standard for `model` on `tier`; null when unknown. */
  priceFactor: number | null;
};

export type ServiceTierOverview = {
  /** A valid `OPENAI_SERVICE_TIER`, which overrides every workload. */
  envTier: OpenAIServiceTier | null;
  defaultTier: OpenAIServiceTier;
  rows: ServiceTierOverviewRow[];
};

/**
 * Read-only view of the OpenAI tier each manifest workload runs on, for
 * `/admin`. The manifest (`serviceTier`) and `OPENAI_SERVICE_TIER` own the
 * value; this only reports it.
 */
export function getServiceTierOverview(
  env: Record<string, string | undefined> = process.env,
): ServiceTierOverview {
  const envTier = parseOpenAIServiceTier(env.OPENAI_SERVICE_TIER);
  const rows = getAiModelsManifest()
    .workloads.filter(
      (workload) =>
        workload.provider.startsWith("openai") && !UNTIERED_INVOCATIONS.has(workload.invocation),
    )
    .map((workload): ServiceTierOverviewRow => {
      const manifestTier = parseOpenAIServiceTier(workload.serviceTier);
      const tier = resolveOpenAIServiceTier(env, manifestTier);
      const model = workload.defaultModel?.trim() || null;
      return {
        id: workload.id,
        title: workload.title,
        model,
        tier,
        // The manifest's tier applies only on a Vercel deployment; locally the row is standard.
        source: envTier ? "env" : manifestTier && tier === manifestTier ? "manifest" : "standard",
        priceFactor: model ? serviceTierPriceFactor(model, tier) : tier === "default" ? 1 : null,
      };
    });
  return { envTier, defaultTier: DEFAULT_OPENAI_SERVICE_TIER, rows };
}
