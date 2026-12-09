/**
 * `deriveBuildSpec` — the top-level orchestrator that assembles the
 * BuildSpec from its derived-field inputs.
 *
 * Split out of `build-spec.ts` (OMTAG-03 wave-rest) — no behavior change.
 * Peer helpers live in `./policy-inference.ts`, `./route-realization.ts`,
 * `./style-pack.ts`, `./token-budgets.ts`, `./references.ts`. The public
 * API is re-exported through `./index.ts`.
 */

import { getInterpretationMode } from "@/lib/ai-models/load-manifest";
import type { BuildIntent } from "@/lib/builder/build-intent";
import type { InferredCapabilities } from "../capability-inference";
import { logInterpretationShadowDiff } from "../orchestrate/interpretation-shadow";
import type { PreGenerationContractContext } from "../contract/pre-generation-contracts";
import type { RoutePlan } from "../route-plan";
import type { ScaffoldManifest } from "../scaffolds/types";
import {
  inferChangeScope,
  inferContextPolicy,
  inferQualityTarget,
  inferVerificationPolicy,
  type BuildSpecBriefSignals,
  type PromptStrategyMetaForBuildSpec,
} from "./policy-inference";
import {
  buildRoutePlanSummary,
  deriveRouteRealizationPolicy,
} from "./route-realization";
import { inferStylePack } from "./style-pack";
import { tokenBudgetsForContextPolicy } from "./token-budgets";
import {
  deriveCapabilityFlags,
  deriveForbiddenPatterns,
  deriveReferenceCategories,
} from "./references";
import type {
  BuildSpec,
  BuildSpecComplexityHint,
  BuildSpecGenerationMode,
  PreviewLifecycleStage,
} from "./types";

type DeriveBuildSpecParams = {
  prompt: string;
  initBuildChoices?: BuildSpec["initBuildChoices"];
  buildIntent: BuildIntent;
  generationMode: BuildSpecGenerationMode;
  resolvedScaffold: ScaffoldManifest | null;
  routePlan: RoutePlan;
  /**
   * `matching.routePlan` = `shadow`: the plan `interpretation` would have
   * chosen (`planRoutesWithShadow`). Only the budget shadow reads it; today's
   * budget uses `routePlan`.
   */
  shadowRoutePlan?: RoutePlan | null;
  preGenerationContracts: PreGenerationContractContext;
  promptStrategyMeta?: PromptStrategyMetaForBuildSpec | null;
  capabilities?: InferredCapabilities | null;
  brief?: BuildSpecBriefSignals;
  /**
   * True when this is the first real code generation in a chat that already
   * has a persistedScaffoldId (e.g. after a contract-gate turn).
   * Treated as effective-init for route realization deferral.
   */
  isFirstCodeGeneration?: boolean;
  /**
   * Route paths whose existing file content is a deferred shell page.
   * On follow-up, routes in this list that the user didn't explicitly
   * target are preserved as shells.
   */
  existingShellRoutePaths?: string[];
  /**
   * Explicit caller-controlled `stage` override.
   * F3 (`"integrations"`) is ONLY entered via this override — never auto-promoted
   * by prompt heuristics or buildIntent shape. Set by the F3 trigger route
   * (`POST /api/engine/chats/[chatId]/finalize-design`).
   */
  stageOverride?: PreviewLifecycleStage;
  /**
   * Follow-up scaffold lock was intentionally released (clear-redesign or
   * major-change). Keep this off the light/fast small-edit path even when the
   * prompt wording looks like a local edit.
   */
  scaffoldUnlockedForMatch?: boolean;
  /**
   * Optional input-context capacity (in tokens) of the model that will
   * actually consume this generation. When provided, `tokenBudgets` are
   * scaled relative to a 200k baseline so a 1M-window model can use a
   * proportionally bigger `systemContextTokens` slice without us having
   * to invent per-tier numbers per provider.
   *
   * Omit (or pass <= 0) to use the legacy default budgets unchanged.
   */
  modelContextWindowTokens?: number;
  /**
   * Byggval (init controls): structured user-chosen complexity.
   * `complex` floors qualityTarget at premium and adds heavy context bias;
   * `simple` only biases context lighter. See {@link BuildSpecComplexityHint}.
   */
  complexityHint?: BuildSpecComplexityHint | null;
};

/**
 * `routePlan` shadow for the build budget: quality target and context policy
 * with and without the word lists. Enum values only, never prompt text.
 */
function logBuildSpecShadow(input: {
  brief: BuildSpecBriefSignals | null | undefined;
  today: { qualityTarget: string; contextPolicy: string };
  interpretation: { qualityTarget: string; contextPolicy: string };
}): void {
  const ids = (value: { qualityTarget: string; contextPolicy: string }) =>
    [`quality:${value.qualityTarget}`, `context:${value.contextPolicy}`];
  try {
    logInterpretationShadowDiff({
      point: "routePlan",
      source: input.brief ? "brief" : "fallback",
      keyword: ids(input.today),
      interpretation: ids(input.interpretation),
    });
  } catch (error) {
    console.warn("[interpretation] build-spec shadow skipped:", error instanceof Error ? error.name : "unknown");
  }
}

export function deriveBuildSpec(params: DeriveBuildSpecParams): BuildSpec {
  const {
    prompt,
    buildIntent,
    generationMode,
    resolvedScaffold,
    routePlan,
    preGenerationContracts,
    promptStrategyMeta = null,
    capabilities = null,
    brief = null,
    isFirstCodeGeneration,
    existingShellRoutePaths,
    stageOverride,
    scaffoldUnlockedForMatch,
    modelContextWindowTokens,
    complexityHint = null,
  } = params;

  const capabilityFlags = deriveCapabilityFlags(capabilities);
  const capabilityHeavy = capabilityFlags.heavy;
  const routeRealization = deriveRouteRealizationPolicy({
    generationMode,
    buildIntent,
    prompt,
    routePlan,
    isFirstCodeGeneration,
    existingShellRoutePaths,
  });

  const changeScope = inferChangeScope({
    prompt,
    generationMode,
    routePlan,
    preGenerationContracts,
  });
  // F3 (`integrations`) is opt-in only via `stageOverride` (the
  // "Bygg integrationer" trigger); never auto-promoted from prompt content.
  const stage = stageOverride ?? "design";
  // Plan 2026-12-08 PR-8: on the first build `matching.routePlan` decides
  // whether quality and context read word lists or only the brief and clicks.
  const briefSignals = generationMode === "init" ? getInterpretationMode("routePlan") : "keyword";
  const readsWords = briefSignals !== "interpretation";
  const qualityInput = {
    prompt,
    buildIntent,
    generationMode,
    resolvedScaffold,
    routePlan,
    routeRealization,
    preGenerationContracts,
    stage,
    isFirstCodeGeneration,
    brief,
    complexityHint,
  };
  const qualityTarget = inferQualityTarget(qualityInput, { qualityWords: readsWords });
  const verificationPolicy = inferVerificationPolicy({
    generationMode,
    changeScope,
    stage,
    capabilityHeavy,
    scaffoldUnlockedForMatch,
  });
  const contextInput = {
    prompt,
    generationMode,
    changeScope,
    buildIntent,
    routePlan,
    routeRealization,
    preGenerationContracts,
    promptStrategyMeta,
    capabilityHeavy,
    scaffoldUnlockedForMatch,
    isFirstCodeGeneration,
    brief,
    complexityHint,
  };
  const { policy: contextPolicy, score: contextPolicyScore } = inferContextPolicy({
    ...contextInput,
    promptComplexityBias: readsWords,
  });
  if (briefSignals === "shadow") {
    // The interpreted budget is computed on the interpreted pages, with the
    // route policy and change scope derived from them, as in `interpretation`.
    const shadowPlan = params.shadowRoutePlan ?? routePlan;
    const shadowRealization = shadowPlan === routePlan ? routeRealization : deriveRouteRealizationPolicy({
      generationMode, buildIntent, prompt, routePlan: shadowPlan, isFirstCodeGeneration, existingShellRoutePaths,
    });
    const shadowScope = shadowPlan === routePlan ? changeScope : inferChangeScope({
      prompt, generationMode, routePlan: shadowPlan, preGenerationContracts,
    });
    const shadowRoutes = { routePlan: shadowPlan, routeRealization: shadowRealization };
    logBuildSpecShadow({
      brief,
      today: { qualityTarget, contextPolicy },
      interpretation: {
        qualityTarget: inferQualityTarget({ ...qualityInput, ...shadowRoutes }, { qualityWords: false, log: false }),
        contextPolicy: inferContextPolicy({
          ...contextInput, ...shadowRoutes, changeScope: shadowScope, promptComplexityBias: false,
        }).policy,
      },
    });
  }

  const styleResult = inferStylePack(prompt, buildIntent, resolvedScaffold, changeScope, brief);

  return {
    ...(params.initBuildChoices && { initBuildChoices: params.initBuildChoices }),
    buildIntent,
    generationMode,
    changeScope,
    scaffoldId: resolvedScaffold?.id ?? null,
    routePlanSummary: buildRoutePlanSummary(routePlan),
    stylePack: styleResult.primary,
    stylePackSecondary: styleResult.secondary,
    qualityTarget,
    stage,
    verificationPolicy,
    contextPolicy,
    contextPolicyScore,
    referenceCategories: deriveReferenceCategories(
      resolvedScaffold,
      routePlan,
      preGenerationContracts,
    ),
    forbiddenPatterns: deriveForbiddenPatterns({
      buildIntent,
      generationMode,
      changeScope,
      stage,
    }),
    tokenBudgets: tokenBudgetsForContextPolicy(contextPolicy, modelContextWindowTokens),
    capabilityFlags,
    routeRealization,
  };
}
