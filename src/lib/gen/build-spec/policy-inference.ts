/**
 * Policy inference: changeScope, qualityTarget, stage,
 * verificationPolicy, contextPolicy + the small-follow-up helper used
 * by `deriveFollowUpContextPolicy`.
 *
 * Split out of `build-spec.ts` (OMTAG-03 wave-rest) — no behavior change.
 */

import type { BuildIntent } from "@/lib/builder/build-intent";
import {
  looksDesignHeavyMessage,
  type PromptStrategyMeta,
} from "@/lib/builder/prompt-orchestration";
import type { FollowUpIntentMode } from "../follow-up-intent-types";
import type { PreGenerationContractContext } from "../contract/pre-generation-contracts";
import {
  hasNegatedRedesignIntent,
  isVisualOnlyFollowUpPrompt,
} from "@/lib/builder/prompt-negation";
import type { RoutePlan } from "../route-plan";
import type { ScaffoldManifest } from "../scaffolds/types";
import { effectiveInitRouteCount } from "./route-realization";
import {
  COPY_GUARD_PATTERNS,
  COPY_PATTERNS,
  FACT_EDIT_PATTERNS,
  FACT_EDIT_WITH_SECTION_LOCATION,
  IMAGERY_FOLLOWUP_ESCAPE_PATTERNS,
  INTEGRATION_PATTERNS,
  LAYOUT_PATTERNS,
  PAGE_ADDITION_PATTERNS,
  REDESIGN_PATTERNS,
  SMALL_FOLLOW_UP_HINT_PATTERNS,
  SMALL_FOLLOW_UP_TARGET_PATTERNS,
  TARGETED_REPAIR_PATTERNS,
  includesAny,
  isInPageSectionRequest,
} from "./prompt-patterns";
import type {
  BuildSpecChangeScope,
  BuildSpecComplexityHint,
  BuildSpecContextPolicy,
  BuildSpecGenerationMode,
  PreviewLifecycleStage,
  BuildSpecQualityTarget,
  BuildSpecVerificationPolicy,
  RouteRealizationPolicy,
} from "./types";

export type PromptStrategyMetaForBuildSpec = Pick<
  PromptStrategyMeta,
  "strategy" | "promptType"
> &
  Partial<Pick<PromptStrategyMeta, "complexityScore">>;

export type BuildSpecBriefSignals = {
  qualityBar?: "clean" | "premium" | "bold-dramatic" | string | null;
  motionLevel?: "minimal" | "moderate" | "lively" | string | null;
  domainProfile?: string | null;
  visualDirection?: {
    styleKeywords?: string[] | null;
    typography?: {
      headings?: string | null;
      body?: string | null;
    } | null;
  } | null;
  toneAndVoice?: string[] | null;
} | null;

/**
 * Promotionsord som signalerar att användaren förväntar sig en visuellt
 * ambitiös, detaljrik leverans. Träffar trippar `qualityTarget = "premium"`
 * även när strukturella signaler (routes, integrations, scaffold-id) saknas.
 *
 * Hålls smal med vilja — ord som "site", "snabb", "enkel" får inte ligga här.
 * Lägg gärna till nya ord vid behov, men logga `quality_target_promoted_for_keyword`
 * i prod först och se om det matchar något verkligt mönster.
 */
const QUALITY_PREMIUM_KEYWORDS = [
  // svenska
  "snygg",
  "snyggt",
  "snygga",
  "påkostad",
  "påkostat",
  "lyxig",
  "lyxigt",
  "exklusiv",
  "exklusivt",
  "rockig",
  "rockigt",
  "atmosfärisk",
  "atmosfäriskt",
  "stämningsfull",
  "stämningsfullt",
  "dramatisk",
  "dramatiskt",
  "detaljrik",
  "detaljrikt",
  // english (svenska "premium" täcker engelska "premium" via samma sträng)
  "premium",
  "luxury",
  "luxurious",
  "elegant",
  "polished",
  "atmospheric",
  "moody",
  "dramatic",
  "high-end",
  "boutique",
  "editorial",
  "cinematic",
  "immersive",
] as const;

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchQualityPremiumKeyword(prompt: string): string | null {
  if (!prompt) return null;
  const lower = prompt.toLowerCase();
  for (const word of QUALITY_PREMIUM_KEYWORDS) {
    // Word-boundary respekterande svensk diakritik. Inte ASCII-`\b`.
    const pattern = new RegExp(
      `(?:^|[^\\p{L}\\p{N}])${escapeRegExpLiteral(word.toLowerCase())}(?:[^\\p{L}\\p{N}]|$)`,
      "iu",
    );
    if (pattern.test(lower)) return word;
  }
  return null;
}

export function inferChangeScope(params: {
  prompt: string;
  generationMode: BuildSpecGenerationMode;
  routePlan: RoutePlan;
  preGenerationContracts: PreGenerationContractContext;
}): BuildSpecChangeScope {
  const { prompt, generationMode, routePlan, preGenerationContracts } = params;
  const integrationCount = preGenerationContracts.contracts.integrations.length;
  const promptLower = prompt.toLowerCase();

  if (generationMode === "init") {
    if (
      integrationCount > 0 ||
      preGenerationContracts.contracts.dataMode === "persisted" ||
      Boolean(preGenerationContracts.contracts.databaseProvider) ||
      Boolean(preGenerationContracts.contracts.authProvider) ||
      Boolean(preGenerationContracts.contracts.paymentProvider)
    ) {
      return "integration";
    }
    if (routePlan.routes.length > 1) return "page-addition";
    return "redesign";
  }

  if (isVisualOnlyFollowUpPrompt(prompt)) return "local-layout";
  if (hasNegatedRedesignIntent(prompt)) {
    if (includesAny(PAGE_ADDITION_PATTERNS, promptLower) && !isInPageSectionRequest(promptLower)) {
      return "page-addition";
    }
    if (includesAny(COPY_PATTERNS, promptLower)) return "copy";
    return "local-layout";
  }
  if (includesAny(REDESIGN_PATTERNS, promptLower)) return "redesign";
  if (
    integrationCount > 0 &&
    includesAny(INTEGRATION_PATTERNS, promptLower)
  ) {
    return "integration";
  }
  if (
    includesAny(PAGE_ADDITION_PATTERNS, promptLower) &&
    !isInPageSectionRequest(promptLower)
  ) {
    return "page-addition";
  }
  const layoutPrompt = promptLower.replace(FACT_EDIT_WITH_SECTION_LOCATION, "$1");
  if (
    (includesAny(COPY_PATTERNS, promptLower) || includesAny(FACT_EDIT_PATTERNS, promptLower)) &&
    (!includesAny(LAYOUT_PATTERNS, layoutPrompt) || includesAny(COPY_GUARD_PATTERNS, promptLower))
  ) {
    return "copy";
  }
  if (includesAny(LAYOUT_PATTERNS, promptLower)) return "local-layout";
  return "local-layout";
}

/**
 * `qualityWords: false` (plan 2026-12-08 PR-8, `matching.routePlan` =
 * `interpretation`): `QUALITY_PREMIUM_KEYWORDS` is not read; the brief's
 * `qualityBar` and the Byggval complexity click remain. `log: false` computes
 * the shadow comparison without repeating the promotion logs.
 */
export type QualityTargetOptions = { qualityWords?: boolean; log?: boolean };

export function inferQualityTarget(params: {
  prompt: string;
  buildIntent: BuildIntent;
  generationMode: BuildSpecGenerationMode;
  resolvedScaffold: ScaffoldManifest | null;
  routePlan: RoutePlan;
  routeRealization: RouteRealizationPolicy;
  preGenerationContracts: PreGenerationContractContext;
  /** Lifecycle stage — an integrations build is never below premium. */
  stage: PreviewLifecycleStage;
  isFirstCodeGeneration?: boolean | null;
  brief?: BuildSpecBriefSignals;
  /** Byggval (init controls): structured complexity choice. */
  complexityHint?: BuildSpecComplexityHint | null;
}, options: QualityTargetOptions = {}): BuildSpecQualityTarget {
  const log: (...args: unknown[]) => void = options.log === false ? () => undefined : console.info;
  const {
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
  } = params;
  if (stage === "integrations") return "premium";

  // Byggval: ett explicit "Komplex"-val golvar init-kvaliteten på premium —
  // samma styrka som brief.qualityBar. "simple" demotar MEDVETET inte:
  // multipage-/signal-promotions skyddar flersidiga byggen från att en
  // enkel-flagga sänker budgeten under vad routes/integrationer kräver.
  if (generationMode === "init" && complexityHint === "complex") {
    log("[build-spec] quality_target_promoted_for_complexity_hint", {
      complexityHint,
      generationMode,
      buildIntent,
      from: "standard",
      to: "premium",
    });
    return "premium";
  }

  const briefQualityBar =
    typeof brief?.qualityBar === "string" ? brief.qualityBar.trim() : "";
  if (
    generationMode === "init" &&
    (briefQualityBar === "premium" || briefQualityBar === "bold-dramatic")
  ) {
    log("[build-spec] quality_target_promoted_for_brief_quality_bar", {
      qualityBar: briefQualityBar,
      generationMode,
      buildIntent,
      from: "standard",
      to: "premium",
    });
    return "premium";
  }

  const advancedScaffoldId =
    resolvedScaffold?.id === "dashboard" ||
    resolvedScaffold?.id === "ecommerce" ||
    resolvedScaffold?.id === "app-shell" ||
    resolvedScaffold?.id === "saas-landing";
  const routeCount = effectiveInitRouteCount({
    generationMode,
    routePlan,
    routeRealization,
    isFirstCodeGeneration,
  });
  const premiumSignals =
    buildIntent === "app" ||
    routeCount > 4 ||
    routePlan.siteType === "content-heavy" ||
    (routePlan.provenance.primarySource === "scaffold" && routeCount >= 3) ||
    preGenerationContracts.contracts.integrations.length > 0 ||
    preGenerationContracts.contracts.dataMode === "persisted" ||
    advancedScaffoldId;

  // Multi-page renders that don't otherwise trip a premium signal still
  // benefit from the higher token / verification budget — single-route
  // landings have one chance to look right, but every additional route
  // multiplies the surface area where a "standard" budget can drop visual
  // polish or cross-route consistency. Promote when we're rendering more
  // than one route at init.
  if (!premiumSignals && routeCount > 1) {
    log("[build-spec] quality_target_promoted_for_multipage", {
      routeCount,
      buildIntent,
      generationMode,
      scaffoldId: resolvedScaffold?.id ?? null,
      from: "standard",
      to: "premium",
    });
    return "premium";
  }

  const matchedWord =
    generationMode === "init" && options.qualityWords !== false ? matchQualityPremiumKeyword(prompt) : null;
  if (matchedWord) {
    log("[build-spec] quality_target_promoted_for_keyword", {
      matchedWord,
      generationMode,
      scaffoldId: resolvedScaffold?.id ?? null,
      buildIntent,
      from: "standard",
      to: "premium",
    });
    return "premium";
  }

  return premiumSignals ? "premium" : "standard";
}

export function inferVerificationPolicy(params: {
  generationMode: BuildSpecGenerationMode;
  changeScope: BuildSpecChangeScope;
  stage: PreviewLifecycleStage;
  capabilityHeavy: boolean;
  scaffoldUnlockedForMatch?: boolean | null;
}): BuildSpecVerificationPolicy {
  const {
    generationMode,
    changeScope,
    stage,
    capabilityHeavy,
    scaffoldUnlockedForMatch,
  } = params;
  // The integrations stage never takes the fast path; its stricter checks
  // are switched on by readers of `stage`, not by a third policy value.
  if (stage === "integrations") return "standard";
  if (generationMode === "followUp" && scaffoldUnlockedForMatch) return "standard";
  if (generationMode === "followUp" && capabilityHeavy) return "standard";
  if (generationMode === "followUp" && changeScope === "copy") {
    return "fast";
  }
  return "standard";
}

function isExplicitSmallFollowUpPrompt(prompt: string): boolean {
  const trimmedPrompt = prompt.trim();
  if (trimmedPrompt.length > 420) return false;
  if (includesAny(IMAGERY_FOLLOWUP_ESCAPE_PATTERNS, trimmedPrompt)) return false;
  if (includesAny(COPY_PATTERNS, trimmedPrompt)) return true;
  if (
    includesAny(LAYOUT_PATTERNS, trimmedPrompt) &&
    (includesAny(SMALL_FOLLOW_UP_TARGET_PATTERNS, trimmedPrompt) ||
      isInPageSectionRequest(trimmedPrompt.toLowerCase()))
  ) {
    return true;
  }
  return (
    includesAny(SMALL_FOLLOW_UP_HINT_PATTERNS, trimmedPrompt) &&
    includesAny(SMALL_FOLLOW_UP_TARGET_PATTERNS, trimmedPrompt)
  );
}

export function deriveFollowUpContextPolicy(params: {
  prompt: string;
  skipIntentClassification?: boolean;
  followUpIntent?: FollowUpIntentMode;
  capabilityHeavy: boolean;
}): BuildSpecContextPolicy {
  const {
    prompt,
    skipIntentClassification = false,
    followUpIntent = "neutral",
    capabilityHeavy,
  } = params;
  if (skipIntentClassification) return "normal";
  if (followUpIntent === "clear-redesign") return "normal";
  if (capabilityHeavy) return "normal";
  if (looksDesignHeavyMessage(prompt)) return "normal";
  if (isExplicitSmallFollowUpPrompt(prompt)) return "light";
  return "normal";
}

/**
 * Signal-summed weights for `inferContextPolicy`. The previous version was
 * a binary OR over a handful of conditions; any single hit jumped straight
 * from `normal` to `heavy` and the boundary cases (e.g. 4 vs 5 routes) were
 * unnecessarily lossy.
 *
 * Now we sum signal weights and threshold:
 *   - score >= HEAVY_THRESHOLD → "heavy"
 *   - else → "normal"
 *
 * Weights are intentionally small integers so that a *combination* of
 * mid-strength signals can still cross HEAVY without any single signal
 * being decisive — except integrations, which alone are a strong indicator
 * of "model needs the extra room to wire things together correctly".
 */
// Q5b (2026-04-21): lowered from 4 → 3 to push more borderline cases into
// `heavy`. Combined with the new `complexityScore`-input below this nets
// roughly 5–15% more requests on heavy budgets — accepted cost for fewer
// "section truncated" pruning incidents on rich prompts. Backfill via env:
// `SAJTMASKIN_CONTEXT_POLICY_HEAVY_THRESHOLD=4` restores the old behavior.
const CONTEXT_POLICY_HEAVY_THRESHOLD =
  Number.parseInt(process.env.SAJTMASKIN_CONTEXT_POLICY_HEAVY_THRESHOLD ?? "", 10) || 3;

// Threshold at which `analyzeComplexity().score` from prompt orchestration
// is treated as "high enough to add a heavy-bias signal".
const COMPLEXITY_SCORE_HEAVY_BIAS_THRESHOLD = 4;

function scoreContextPolicy(params: {
  generationMode: BuildSpecGenerationMode;
  buildIntent: BuildIntent;
  routePlan: RoutePlan;
  routeRealization: RouteRealizationPolicy;
  preGenerationContracts: PreGenerationContractContext;
  promptStrategyMeta?: PromptStrategyMetaForBuildSpec | null;
  capabilityHeavy: boolean;
  isFirstCodeGeneration?: boolean | null;
  brief?: BuildSpecBriefSignals;
  complexityHint?: BuildSpecComplexityHint | null;
  /** `false` drops the prompt-complexity bump (word-derived); default today. */
  promptComplexityBias?: boolean;
}): number {
  const {
    generationMode,
    buildIntent,
    routePlan,
    routeRealization,
    preGenerationContracts,
    promptStrategyMeta,
    capabilityHeavy,
    isFirstCodeGeneration,
    brief,
    complexityHint,
  } = params;
  let score = 0;

  if (generationMode === "init") score += 1;
  if (buildIntent === "app") score += 2;
  if (capabilityHeavy) score += 1;
  if (generationMode === "init" && brief?.qualityBar === "bold-dramatic") score += 2;
  else if (generationMode === "init" && brief?.qualityBar === "premium") score += 1;
  if (generationMode === "init" && brief?.motionLevel === "lively") score += 1;
  // Byggval: samma viktklass som brief-signalerna — "komplex" ger heavy-bias,
  // "enkel" drar EN poäng lättare (tunga signaler som integrationer/app-shell
  // vinner fortfarande enkelt över den).
  if (generationMode === "init" && complexityHint === "complex") score += 2;
  else if (generationMode === "init" && complexityHint === "simple") score -= 1;

  if (
    promptStrategyMeta?.strategy === "phase_plan_build_refine" ||
    promptStrategyMeta?.strategy === "preserved"
  ) {
    score += 2;
  }

  // Q5b: high prompt complexity (many bullets, sections, requirement keywords,
  // attachments) gets a heavy-bias bump. analyzeComplexity returns 0–9.
  // Plan 2026-12-08 PR-8: under `routePlan` = `interpretation` the bump is
  // dropped. The score sums structure (lines, bullets, headings, links,
  // attachments) with design and requirement word lists, so the whole bump
  // goes; the brief's qualityBar, motionLevel and pages and the Byggval
  // complexity click carry the weight.
  if (
    params.promptComplexityBias !== false &&
    typeof promptStrategyMeta?.complexityScore === "number" &&
    promptStrategyMeta.complexityScore >= COMPLEXITY_SCORE_HEAVY_BIAS_THRESHOLD
  ) {
    score += 1;
  }

  const integrationCount = preGenerationContracts.contracts.integrations.length;
  if (integrationCount > 0) score += 3;
  if (integrationCount >= 3) score += 1;
  if (preGenerationContracts.contracts.dataMode === "persisted") score += 2;

  const routeCount = effectiveInitRouteCount({
    generationMode,
    routePlan,
    routeRealization,
    isFirstCodeGeneration,
  });
  if (routeCount > 4) score += 2;
  else if (routeCount >= 3) score += 1;

  const routePlanHeavyStructure =
    routePlan.siteType === "app-shell" ||
    (routePlan.siteType === "content-heavy" && routeCount > 1) ||
    (routePlan.provenance.primarySource === "scaffold" && routeCount >= 3);
  if (routePlanHeavyStructure) score += 2;

  return score;
}

export function inferContextPolicy(params: {
  prompt: string;
  generationMode: BuildSpecGenerationMode;
  changeScope: BuildSpecChangeScope;
  buildIntent: BuildIntent;
  routePlan: RoutePlan;
  routeRealization: RouteRealizationPolicy;
  preGenerationContracts: PreGenerationContractContext;
  promptStrategyMeta?: PromptStrategyMetaForBuildSpec | null;
  capabilityHeavy: boolean;
  scaffoldUnlockedForMatch?: boolean | null;
  isFirstCodeGeneration?: boolean | null;
  brief?: BuildSpecBriefSignals;
  /** Byggval (init controls): structured complexity choice. */
  complexityHint?: BuildSpecComplexityHint | null;
  /** See `scoreContextPolicy`; `false` under `routePlan` = `interpretation`. */
  promptComplexityBias?: boolean;
}): { policy: BuildSpecContextPolicy; score: number } {
  const {
    prompt,
    generationMode,
    changeScope,
    capabilityHeavy,
    scaffoldUnlockedForMatch,
  } = params;
  if (capabilityHeavy) {
    // `capabilityHeavy` lights up for any key in `HEAVY_CAPABILITY_KEYS`
    // (capability-inference.ts) — including `needsGame`, `needs3D`,
    // `needsPhysics`, `needsPayments`, `needsAuth`, `needsForms`,
    // `needsCarousel`, `needsCharts`, `needsPremiumVisuals`, `needsAppShell`,
    // `needsDataUI`, `needsEcommerce`, `needsCommandSearch`. All of these
    // need heavy context regardless of changeScope so the interactive-game
    // dossier (or any capability dossier) fits next to scaffold + brief
    // blocks without the budget pass dropping it.
    const score = scoreContextPolicy(params);
    return { policy: "heavy", score: Math.max(score, CONTEXT_POLICY_HEAVY_THRESHOLD) };
  }
  if (generationMode === "followUp" && (changeScope === "copy" || changeScope === "local-layout")) {
    if (scaffoldUnlockedForMatch) {
      return { policy: "normal", score: 0 };
    }
    if (includesAny(TARGETED_REPAIR_PATTERNS, prompt)) {
      return { policy: "normal", score: 0 };
    }
    return {
      policy: deriveFollowUpContextPolicy({ prompt, capabilityHeavy }),
      score: 0,
    };
  }

  const score = scoreContextPolicy(params);
  if (score >= CONTEXT_POLICY_HEAVY_THRESHOLD) {
    return { policy: "heavy", score };
  }
  return { policy: "normal", score };
}
