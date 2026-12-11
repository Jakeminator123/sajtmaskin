import type { BuildIntent } from "@/lib/builder/build-intent";
import type { FollowUpCapabilityDetection } from "@/lib/builder/follow-up-capability-detection";
import { stripFocusPointAppendix } from "@/lib/builder/focus-point-prompt";
import { inferCapabilities } from "@/lib/gen/capability-inference";
import {
  buildFollowUpBriefFromSnapshot,
  buildFollowUpContract,
} from "@/lib/gen/orchestration-snapshot";
import type { OrchestrationInput } from "@/lib/gen/orchestrate";
import type { CodeFile } from "@/lib/gen/parser";
import { resolveFollowUpDesignChange } from "@/lib/gen/scaffold-variants/matcher";
import { canonicalDesignRequest } from "@/lib/gen/scaffold-variants/variant-hints";
import { getScaffoldById } from "@/lib/gen/scaffolds/registry";
import { buildImportedRepoContractContext } from "@/lib/templates/imported-repo-contract";

import type { ParsedChatRequestMeta } from "./parse-chat-request-meta";

export type FollowUpOrchestrationInputMode = "plan" | "codegen";

export interface BuildFollowUpOrchestrationInputParams {
  mode: FollowUpOrchestrationInputMode;
  optimizedMessage: string;
  message: string;
  originalCustomerPrompt?: string;
  customerIntent?: OrchestrationInput["customerIntent"];
  /** Set only outside `keyword` (shadow); see {@link OrchestrationInput.interpretationCandidate}. */
  interpretationCandidate?: OrchestrationInput["interpretationCandidate"];
  /** See {@link OrchestrationInput.interpretationExempt} (F1 on #2068). */
  interpretationExempt?: boolean;
  buildIntent: BuildIntent;
  parsedMeta: Pick<
    ParsedChatRequestMeta,
    | "brief"
    | "themeColors"
    | "designThemePreset"
    | "scaffoldMode"
    | "scaffoldId"
    | "lifecycleStage"
    // Byggval hints: only consumed when `!hasFollowUpBase` (first codegen
    // after plan/contract). Normal follow-ups ignore them.
    | "pageCountHint"
    | "styleKeywordsHint"
    | "toneKeywordsHint"
    | "styleChoiceHint"
    | "colorModeHint"
    | "complexityHint"
    | "buildIntentExplicit"
  > &
    Partial<Pick<ParsedChatRequestMeta, "buildMethod" | "initBuildChoices" | "variantBriefCandidateIds" | "buildOrder" | "pageTopics" | "campaignDraftLead" | "campaignFirstBuild" | "campaignDraftPhotos">>;
  resolvedImageGenerations: boolean;
  designReferences: OrchestrationInput["designReferences"];
  /**
   * User-turn attachments. Forwarded so the source receipt can see whether
   * the variant still image survives the vision-channel cap.
   */
  requestAttachments?: OrchestrationInput["requestAttachments"];
  persistedScaffoldId: string | null;
  previousFilesCount: number;
  hasFollowUpBase: boolean;
  ignorePersistedScaffoldForMatch: boolean;
  promptStrategyMeta: OrchestrationInput["promptStrategyMeta"];
  existingRoutePaths: string[];
  existingShellRoutePaths: string[];
  /**
   * All previous-version file paths. Forwarded as-is to orchestrate so the
   * dossier renderer can skip verbatim blocks for files that already exist
   * in `## Current Project Files`. Defaults to `[]` for plan mode / callers
   * that don't carry the full file list.
   */
  previousFilePaths?: string[];
  /** Exact selected parent-version files used to derive imported-repo current state. */
  previousFiles?: readonly CodeFile[];
  followUpCapabilityDetection: FollowUpCapabilityDetection;
  followUpIntent: OrchestrationInput["followUpIntent"] | null;
  /**
   * P2 F3-loop (åtgärd 2): dossier capability ids derived from an APPROVED
   * F3 integration proposal (provider → capability via
   * `mapProviderKeysToDossierCapabilities`). Merged into
   * `requestedDossierCapabilities` unconditionally — the approval reply
   * text ("Godkänn förslag") carries no capability keywords, so without
   * this the build round would run without the hard-dossier templates.
   */
  additionalDossierCapabilities?: string[];
  /**
   * Provider keys from the same APPROVED F3 proposal (e.g. `["mongodb"]`).
   * Forwarded as `dossierProviderHints` so sibling selection under a shared
   * capability keeps the approved provider — the approval reply text alone
   * would fall back to the capability default (Codex P1 on PR #445).
   */
  approvedProviders?: string[] | null;
  orchestrationSnapshot: Record<string, unknown> | null;
  priorDesignPlan?: OrchestrationInput["priorDesignPlan"];
  engineModelId: string;
  /**
   * Variant read from `orchestration_snapshot.variantId`. This helper classifies
   * it at the codegen boundary: a versionless first generation receives an init
   * hint, while a file-backed follow-up receives an accepted variant lock.
   */
  snapshotVariantId?: string | null;
  customInstructions?: string;
  /** Företagsuppgifter for the chat's app project; `null` when none are set. */
  businessFacts?: OrchestrationInput["businessFacts"];
  chatId?: string;
  priorQualityTarget?: OrchestrationInput["priorQualityTarget"];
  requestKind?: OrchestrationInput["requestKind"];
  /**
   * Env keys the project has a real stored value for (resolved by the stream
   * caller from `getStoredProjectEnvVarMap`). Forwarded to orchestrate so the
   * hard-dossier `configured` prompt signal reflects the project's env instead
   * of the platform `process.env` (fix-isconfigured).
   */
  configuredEnvKeys?: ReadonlySet<string>;
  /** File-derived parent-version F3 build plan from the readiness gate. */
  tier3BuildSpec?: OrchestrationInput["tier3BuildSpec"];
  /**
   * True when the chat started from a verbatim repo import (v0-template /
   * ZIP) — `edit_kind="imported_repo"` in the chat's version history. Forces
   * `scaffoldMode: "off"` (no scaffold auto-match onto an arbitrary repo) and
   * threads `importedRepoMode` to orchestrate/system-prompt so the LLM edits
   * the repo on its own terms instead of assuming the scaffold stack.
   */
  importedRepoMode?: boolean;
}

function buildClearRedesignBriefFallbackFromSnapshot(
  snapshot: Record<string, unknown> | null,
): Record<string, unknown> | null {
  const snapshotBrief = buildFollowUpBriefFromSnapshot(snapshot);
  if (!snapshotBrief) return null;

  const fallback: Record<string, unknown> = {};
  const requestedCapabilities = snapshotBrief.requestedCapabilities;
  if (Array.isArray(requestedCapabilities) && requestedCapabilities.length > 0) {
    fallback.requestedCapabilities = requestedCapabilities;
  }
  if (typeof snapshotBrief.domainProfile === "string") {
    fallback.domainProfile = snapshotBrief.domainProfile;
  }
  if (typeof snapshotBrief.projectTitle === "string") {
    fallback.projectTitle = snapshotBrief.projectTitle;
  }
  if (typeof snapshotBrief.brandName === "string") {
    fallback.brandName = snapshotBrief.brandName;
  }

  return Object.keys(fallback).length > 0 ? fallback : null;
}

function resolveFollowUpActiveBrief(
  params: BuildFollowUpOrchestrationInputParams,
  activeScaffoldId: string | null,
): Record<string, unknown> | null {
  if (params.parsedMeta.brief) {
    return params.parsedMeta.brief;
  }
  const scaffold = !params.importedRepoMode && params.parsedMeta.scaffoldMode !== "off" && activeScaffoldId
    ? getScaffoldById(activeScaffoldId)
    : null;
  if (params.hasFollowUpBase && (
    params.followUpIntent === "clear-redesign" ||
    params.ignorePersistedScaffoldForMatch ||
    resolveFollowUpDesignChange(canonicalDesignRequest(params.parsedMeta, params.message), scaffold?.id)
  )) {
    return buildClearRedesignBriefFallbackFromSnapshot(params.orchestrationSnapshot);
  }
  return buildFollowUpBriefFromSnapshot(params.orchestrationSnapshot);
}

export function buildFollowUpOrchestrationInput(
  params: BuildFollowUpOrchestrationInputParams,
): OrchestrationInput {
  const followUpContract = buildFollowUpContract({
    snapshot: params.orchestrationSnapshot,
    persistedScaffoldId: params.persistedScaffoldId,
    persistedVariantId: params.snapshotVariantId,
    existingRoutePaths: params.existingRoutePaths,
    existingShellRoutePaths: params.existingShellRoutePaths,
    priorQualityTarget: params.priorQualityTarget,
  });
  const detectedDossierCapabilities =
    params.hasFollowUpBase &&
    params.followUpCapabilityDetection.capabilityIds.length > 0 &&
    params.followUpIntent !== "capability-modify";
  const capabilityModifyHint =
    params.hasFollowUpBase &&
    params.followUpIntent === "capability-modify" &&
    params.followUpCapabilityDetection.capabilityIds.length > 0
      ? {
          capabilityIds: params.followUpCapabilityDetection.capabilityIds,
          references: params.followUpCapabilityDetection.modifyReferenceMatches,
        }
      : null;

  const importedRepoMode = params.importedRepoMode === true;

  // Keep focus-point metadata on the model prompt / raw message, but do not
  // let marked link text (e.g. PORTFOLIO) drive keyword route inference.
  const routePlanPrompt = stripFocusPointAppendix(params.message);

  // First codegen after plan/contract has no version base yet — Byggval
  // hints from the answering turn must reach orchestrate the same way init
  // create does. Once a follow-up base exists, route freeze / snapshot own
  // these signals and client-sent leftovers must not override them.
  const initBuildHints = params.hasFollowUpBase
    ? null
    : {
        initBuildChoices: params.parsedMeta.initBuildChoices,
        pageCountHint: params.parsedMeta.pageCountHint,
        styleKeywordsHint: params.parsedMeta.styleKeywordsHint.length
          ? params.parsedMeta.styleKeywordsHint
          : undefined,
        toneKeywordsHint: params.parsedMeta.toneKeywordsHint.length
          ? params.parsedMeta.toneKeywordsHint
          : undefined,
        styleChoiceHint: params.parsedMeta.styleChoiceHint,
        colorModeHint: params.parsedMeta.colorModeHint,
        complexityHint: params.parsedMeta.complexityHint,
        buildIntentExplicit: params.parsedMeta.buildIntentExplicit || undefined,
        // The mail link's chosen parts, saved as page suggestions (ägarbeslut 2026-12-10).
        ...(params.parsedMeta.pageTopics?.length && { pageTopics: params.parsedMeta.pageTopics }),
        // Set only by the campaign's first-build phase (SKISSGOLV): its own file surface.
        ...(params.parsedMeta.campaignFirstBuild && { campaignFirstBuild: true }),
        // Set only by the same phase (FOTO): the draft's hero photograph is the opening's bound source.
        ...(params.parsedMeta.campaignDraftPhotos?.length && { campaignDraftPhotos: true }),
        // Samordnarbeslut 2026-12-10: a site analysis plans its pages as before
        // the one-page default, also when it is built after an approved plan.
        ...(params.parsedMeta.buildMethod === "audit" && { firstBuildPageCount: null }),
      };

  const commonInput: OrchestrationInput = {
    prompt: params.optimizedMessage,
    rawPrompt: params.message,
    originalCustomerPrompt: params.originalCustomerPrompt,
    customerIntent: params.customerIntent,
    agentCapabilityIds: params.parsedMeta.buildOrder?.references?.capabilities,
    ...(params.interpretationCandidate && { interpretationCandidate: params.interpretationCandidate }),
    ...(params.interpretationExempt && { interpretationExempt: true }),
    priorDesignPlan: params.priorDesignPlan,
    routePlanPrompt,
    buildSpecPrompt: params.message,
    contractsPrompt: params.message,
    capabilitiesPrompt: params.message,
    scaffoldMatchPrompt: params.message,
    buildIntent: params.buildIntent,
    buildMethod: params.parsedMeta.buildMethod,
    // Imported repos never get a scaffold matched/pinned onto them — the
    // repo is the project. resolve-base additionally neutralizes any
    // persisted scaffold id when `importedRepoMode` is set.
    scaffoldMode: importedRepoMode ? "off" : params.parsedMeta.scaffoldMode,
    scaffoldId: importedRepoMode ? null : params.parsedMeta.scaffoldId,
    importedRepoMode,
    importedRepoContractContext:
      importedRepoMode && params.previousFiles
        ? buildImportedRepoContractContext(params.previousFiles, params.orchestrationSnapshot)
        : undefined,
    ...(initBuildHints ?? {}),
    brief: resolveFollowUpActiveBrief(params, followUpContract.scaffoldId),
    variantBriefCandidateIds: params.parsedMeta.variantBriefCandidateIds,
    themeColors: params.parsedMeta.themeColors,
    imageGenerations: params.resolvedImageGenerations,
    designThemePreset: params.parsedMeta.designThemePreset,
    designReferences: params.designReferences,
    requestAttachments: params.requestAttachments,
    // Set only by the campaign's first-build phase (`parsedMeta.campaignDraftLead`).
    ...(params.parsedMeta.campaignDraftLead && { campaignDraftLeads: true }),
    persistedScaffoldId: params.persistedScaffoldId,
    previousFilesCount: params.previousFilesCount,
    generationMode: params.hasFollowUpBase ? "followUp" : undefined,
    isFirstCodeGeneration: !params.hasFollowUpBase && Boolean(params.persistedScaffoldId),
    ignorePersistedScaffoldForMatch: params.ignorePersistedScaffoldForMatch,
    promptStrategyMeta: params.promptStrategyMeta,
    existingRoutePaths: params.existingRoutePaths,
    existingShellRoutePaths: params.existingShellRoutePaths,
    previousFilePaths: params.previousFilePaths ?? [],
    previousFiles: params.previousFiles,
    capabilities: params.hasFollowUpBase ? inferCapabilities(params.message) : undefined,
    requestedDossierCapabilities: (() => {
      const merged = Array.from(
        new Set([
          ...(detectedDossierCapabilities ? params.followUpCapabilityDetection.capabilityIds : []),
          ...(params.additionalDossierCapabilities ?? []),
        ]),
      );
      return merged.length > 0 ? merged : undefined;
    })(),
    dossierProviderHints: (() => {
      if (params.approvedProviders && params.approvedProviders.length > 0) {
        return params.approvedProviders;
      }
      // The explicit “Bygg integrationer” transition persists exact dossier
      // ids as F3-approved provider hints. Reuse them on every F3 round so a
      // generic button message cannot swap MongoDB/Neon/Supabase/Clerk back to
      // the capability default.
      if (
        params.parsedMeta.lifecycleStage === "integrations" &&
        (followUpContract.f3ApprovedProviders?.length ?? 0) > 0
      ) {
        return followUpContract.f3ApprovedProviders;
      }
      return undefined;
    })(),
    requestedCapabilityTiers: detectedDossierCapabilities
      ? params.followUpCapabilityDetection.tierByCapability
      : undefined,
    capabilityModifyHint,
    engineModelId: params.engineModelId,
    lifecycleStage: params.parsedMeta.lifecycleStage,
    tier3BuildSpec: params.tier3BuildSpec,
    configuredEnvKeys: params.configuredEnvKeys,
    // 5-1: consolidate the scattered inherited/frozen follow-up signals into
    // one readable object. Additive — does not change how the fields above
    // are read by orchestrate (parity preserved).
    followUpContract,
    // Shared by plan and codegen: a follow-up plan for `clear-redesign`
    // must see the same intent as codegen so compact-mode and variant
    // inspiration resolve the same way (K3).
    followUpIntent: params.hasFollowUpBase ? (params.followUpIntent ?? undefined) : undefined,
    // Plan and codegen read the same facts so the plan cannot promise hours the
    // build then renders differently.
    businessFacts: params.businessFacts ?? null,
  };

  if (params.mode === "plan") {
    return commonInput;
  }

  return {
    ...commonInput,
    ...(params.hasFollowUpBase
      ? { persistedVariantId: params.snapshotVariantId }
      : { variantHintId: params.snapshotVariantId }),
    customInstructions: params.customInstructions,
    chatId: params.chatId,
    priorQualityTarget: params.priorQualityTarget,
    requestKind: params.requestKind ?? null,
  };
}
