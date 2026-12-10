/**
 * Shared own-engine stream assembly for POST /chats/stream and POST /chats/[chatId]/stream.
 * Routes keep auth, credits, and persistence; this module keeps generation SSE meta consistent.
 */
import { buildDeepBriefVisibility, readBriefAssumptionLines } from "@/lib/builder/deep-brief-visibility";
import type { PromptStrategyMeta } from "@/lib/builder/prompt-orchestration";
import type { BuildSpec } from "@/lib/gen/build-spec";
import { filterRemovedCapabilitiesFromBriefSummary } from "@/lib/gen/capability-removal";
import { describeCapabilityLabels } from "@/lib/gen/dossiers/registry";
import type { GenerationSource } from "@/lib/gen/generation-input-package";
import type { DynamicContextPruning } from "@/lib/gen/system-prompt";
import type { OrchestrationBase } from "@/lib/gen/orchestrate";
import type { GenerationStreamMeta } from "@/lib/providers/own-engine/generation-stream";
import type { CanonicalModelId } from "@/lib/models/catalog";

function extractBriefSummary(brief: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!brief || typeof brief !== "object") return null;
  const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const strList = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0).slice(0, 6) : [];
  // Capability list can be longer than 6 (Stripe + auth + analytics + ai-chat …).
  // Cap at 16 to keep snapshot small but not lose coverage.
  const capList = (v: unknown): string[] =>
    Array.isArray(v)
      ? v
          .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
          .map((s) => s.trim().toLowerCase())
          .slice(0, 16)
      : [];
  const compact = <T extends Record<string, string | undefined>>(value: T | undefined): T | undefined =>
    value && Object.values(value).some(Boolean) ? value : undefined;
  const vis = brief.visualDirection as Record<string, unknown> | undefined;
  const palette = vis?.colorPalette as Record<string, unknown> | undefined;
  const typography = vis?.typography as Record<string, unknown> | undefined;
  const domainProfile = brief.domainProfile;
  const colorPalette = compact(palette ? {
    primary: str(palette.primary),
    secondary: str(palette.secondary),
    accent: str(palette.accent),
    background: str(palette.background),
    text: str(palette.text),
  } : undefined);
  const typographySummary = compact(typography ? {
    headings: str(typography.headings),
    body: str(typography.body),
  } : undefined);
  const domainProfileSummary =
    typeof domainProfile === "string"
      ? { domain: str(domainProfile), industry: undefined }
      : domainProfile && typeof domainProfile === "object"
        ? {
            domain: str((domainProfile as Record<string, unknown>).domain),
            industry: str((domainProfile as Record<string, unknown>).industry),
          }
        : undefined;
  return {
    projectTitle: str(brief.projectTitle) ?? str(brief.siteName),
    brandName: str(brief.brandName),
    styleKeywords: strList(vis?.styleKeywords),
    toneKeywords: strList(brief.toneAndVoice),
    qualityBar: str(brief.qualityBar),
    motionLevel: str(brief.motionLevel),
    primaryCTA: str(brief.primaryCallToAction),
    // M#818-1: seasonal/campaign signals from Deep Brief must survive into
    // follow-ups (guidance-resolvers consume them per turn). `pages[]` is
    // deliberately NOT snapshotted — follow-up IA is derived from the base
    // version's files via the route freeze, which is the fresher truth.
    seasonalHints: strList(brief.seasonalHints),
    colorPalette,
    typography: typographySummary,
    // Persist capability + domain so follow-ups can drive deterministic
    // dossier selection (`selectDossiersForRequest`) without re-running
    // Deep Brief. Without this, capability-driven dossiers are silently
    // dropped on every follow-up — tracked as bug A1+A2 in the
    // 2026-04-21 LLM-flow audit.
    requestedCapabilities: capList(brief.requestedCapabilities),
    domainProfile: compact(domainProfileSummary),
  };
}

export type OwnEngineGenerationStreamMetaInput = {
  engineModel: string;
  resolvedModelTier: CanonicalModelId;
  buildProfileId: string;
  buildProfileLabel: string;
  resolvedThinking: boolean;
  resolvedImageGenerations: boolean;
  strategyMeta: PromptStrategyMeta;
  orchestrationBase: OrchestrationBase;
  buildSpec: BuildSpec;
  engineSystemPromptLength: number;
  metaBriefApplied: boolean;
  metaBrief?: Record<string, unknown> | null;
  customInstructionsLength: number;
  scaffoldId: string | null;
  variantId?: string | null;
  variantSelection?: import("@/lib/gen/scaffold-variants").VariantSelection;
  variantTemplateId?: string | null;
  sources?: GenerationSource[];
  dynamicContextPruning?: DynamicContextPruning;
} & (
  | { routeVariant: "new-chat"; chatPrivacy: string; scaffoldLabel: string | null }
  | { routeVariant: "follow-up" }
);

/**
 * Builds the `meta` object passed to `createOwnEngineGenerationStream`.
 * Follow-up responses intentionally omit `chatPrivacy` / `scaffoldLabel`.
 */
export function buildOwnEngineGenerationStreamMeta(
  input: OwnEngineGenerationStreamMetaInput,
): GenerationStreamMeta {
  const { orchestrationBase: orch, strategyMeta: sm } = input;
  const selectedDossierIds =
    orch.dossierSelection?.selected.map((selected) => selected.entry.id) ?? [];
  const requestedCapabilities = orch.dossierRequestedCapabilities ?? [];
  const removedCapabilities = orch.removedCapabilities ?? [];
  const readdedCapabilities = orch.readdedCapabilities ?? [];
  const mutedCapabilities = orch.mutedCapabilities ?? [];
  const mutedDossierIds = orch.mutedDossierIds ?? [];
  const effectiveBrief = orch.effectiveBrief ?? input.metaBrief;
  const briefSummary = filterRemovedCapabilitiesFromBriefSummary(
    extractBriefSummary(effectiveBrief),
    removedCapabilities,
  );
  const meta: GenerationStreamMeta = {
    modelId: input.engineModel,
    modelTier: input.resolvedModelTier,
    buildProfileId: input.buildProfileId,
    buildProfileLabel: input.buildProfileLabel,
    enginePath: "own-engine",
    thinking: input.resolvedThinking,
    imageGenerations: input.resolvedImageGenerations,
    scaffoldId: input.scaffoldId,
    scaffoldSelection: orch.scaffoldSelection ?? null,
    capabilities: orch.capabilities,
    contractDataMode: orch.preGenerationContracts.contracts.dataMode,
    contractDatabaseProvider: orch.preGenerationContracts.contracts.databaseProvider ?? null,
    contractAuthProvider: orch.preGenerationContracts.contracts.authProvider ?? null,
    contractPaymentProvider: orch.preGenerationContracts.contracts.paymentProvider ?? null,
    contractIntegrations: orch.preGenerationContracts.contracts.integrations,
    contractEnvVars: orch.preGenerationContracts.contracts.envVars,
    unresolvedContractDecisions: orch.preGenerationContracts.unresolvedDecisions,
    promptStrategy: sm.strategy,
    promptType: sm.promptType,
    // Plan 03 (short): "user" | "auto_repair" — exposed in the SSE meta
    // so client-side `stream-handlers.ts` can show "Källa: Auto-repair
    // (server-driven)" on the Prompt strategy tool part.
    promptSource: sm.promptSource,
    promptBudgetTarget: sm.budgetTarget,
    promptOriginalLength: sm.originalLength,
    promptOptimizedLength: sm.optimizedLength,
    promptReductionRatio: sm.reductionRatio,
    promptStrategyReason: sm.reason,
    promptComplexityScore: sm.complexityScore,
    buildSpec: input.buildSpec,
    systemPromptLength: input.engineSystemPromptLength,
    briefApplied: input.metaBriefApplied,
    briefSummary,
    customerIntent: orch.customerIntent ?? null,
    // D2 (plan 2026-12-08 §5.6): only on the safe default; finalize turns it
    // into the customer's card and the telemetry row's reason.
    ...(orch.interpretationFallback && { interpretationFallback: orch.interpretationFallback }),
    selectedDossierIds,
    requestedCapabilities,
    instructionDossierIds: orch.instructionDossierIds ?? [],
    mutedCapabilities,
    mutedDossierIds,
    mutedCapabilityLabels: describeCapabilityLabels(mutedCapabilities),
    fileEvidenceCapabilities: orch.fileEvidenceCapabilities ?? [],
    removedCapabilities,
    readdedCapabilities,
    removedDossierIds: orch.removedDossierIds ?? [],
    f3ApprovedCapabilities: orch.f3ApprovedCapabilities ?? [],
    f3ApprovedProviders: orch.f3ApprovedProviders ?? [],
    customInstructionsLength: input.customInstructionsLength,
    variantId: input.variantId ?? null,
    variantSelection: input.variantSelection ?? null,
    variantTemplateId: input.variantTemplateId ?? null,
  };
  if (input.sources && input.sources.length > 0) {
    meta.sources = input.sources;
  }
  // Only a first build plans suggestions. A follow-up omits the key, so the
  // shallow snapshot merge keeps the first build's list.
  const suggestedPages = orch.routePlan?.suggestedPages;
  if (suggestedPages && suggestedPages.length > 0) meta.suggestedPages = suggestedPages;
  if (input.dynamicContextPruning) {
    meta.dynamicContextPruning = input.dynamicContextPruning;
  }
  if (input.routeVariant === "new-chat") {
    const visibility = buildDeepBriefVisibility(effectiveBrief);
    if (visibility.reasoning) meta.deepBriefReasoning = visibility.reasoning;
    if (visibility.blueprint) meta.deepBriefBlueprint = visibility.blueprint;
    // H09: the customer card reads these lines; the admin log keeps them inside reasoning/ritning.
    const assumptions = readBriefAssumptionLines(effectiveBrief);
    if (assumptions.length > 0) meta.deepBriefAssumptions = assumptions;
    (meta as Record<string, unknown>).chatPrivacy = input.chatPrivacy;
    (meta as Record<string, unknown>).scaffoldLabel = input.scaffoldLabel;
  }
  return meta;
}
