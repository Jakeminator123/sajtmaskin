import { describeRetainedOnePageRoute, findRetainedOnePageRoutes } from "@/lib/gen/route-plan/route-plan-verify";
import { extractAppRoutePathsFromFilePaths } from "@/lib/gen/route-plan/path-utils";
/**
 * `finalizeAndSaveVersion` — the shared post-generation pipeline:
 *   URL expansion → autofix → (fast-path: syntax, images, verifier,
 *   parse/merge/preflight) → persist assistant + version → side effects
 *   (snapshot, preflight logs, telemetry, generation log, optional
 *   verification-fail mark).
 *
 * Why URL expansion runs first: `expandUrls` rewrites `{{MEDIA_N}}`
 * aliases into real URLs, which can appear inside import paths. Running
 * autofix on aliased paths could mis-trigger import rewrites (F2 SDK
 * guard, bare-import resolver), so we expand first and then let the
 * deterministic autofix see the final import strings. The internal
 * `runAutoFix` call inside `validateAndFix` is therefore redundant on
 * this path and is suppressed via `alreadyMechanicallyFixed: true`.
 *
 * Assistant row + draft version are persisted in one DB transaction
 * (no orphan assistant if version insert fails). Steps after that
 * (preflight error logs, telemetry, generation log, verification state)
 * are best-effort: the user already has a saved version + message;
 * failures there are logged but do not roll back the version.
 *
 * Split out of `finalize-version.ts` (OMTAG-03 wave-rest) — no behavior
 * change. Phase helpers live in `./fast-path.ts`, `./verifier-phase.ts`,
 * `./preflight-phase.ts`. Post-persist side effects live in
 * `./persist-side-effects.ts`.
 */

import { prepareRegistrySection, type PreparedRegistrySection } from "@/lib/sajtmaskin-registry/customer-section";
import { debugLog, warnLog } from "@/lib/utils/debug";
import { devLogAppend } from "@/lib/logging/dev-log";
import { emit as emitBusEvent } from "@/lib/logging/event-bus";
import { observePhase, recordPhaseDuration } from "@/lib/observability/metrics";
// Side-effect import: installs the default devLog-mirror subscriber so
// `preflight.summary`/`server-verify.policy` entries keep flowing into
// `generation-log-writer.ts` after the cut-over.
import "@/lib/logging/event-bus-subscribers";
import * as chatRepo from "@/lib/db/chat-repository-pg";
import {
  OWN_ENGINE_POST_STREAM_PIPELINE,
  type OwnEnginePostStreamPhaseId,
} from "../finalize-pipeline-contract";
import { postFinalizeQualityGateIncludesTypecheck } from "../post-finalize-policies";
import { hasBuildBreakingVerifierFindings } from "@/lib/gen/preview/should-start-preview";
import { readCustomerStructuralEditForPrompt } from "@/lib/builder/customer-intent";
import {
  customerFormReplacementDrift,
  isExclusiveHomepageContactFormOrder,
  prepareCustomerFormReplacement,
  resolveContactFormEdit,
} from "@/lib/gen/context/customer-form-replacement";
import { isVersionSnapshotRevision } from "@/lib/gen/context/version-snapshot-source";
import { assessFocusedIllustration, readFocusedIllustration } from "@/lib/gen/context/focused-illustration";
import { parseStoredCodeFilesJson } from "@/lib/gen/stored-code-files";
import { findUnclosedCodeProjectFile, parseCodeProject, serializeCodeProject } from "@/lib/gen/parser";
import { collectBuiltTier3SdkModules } from "@/lib/integrations/tier3-sdk-deny";
import { verifyAcceptedRegistrySource } from "@/lib/gen/orchestrate/source-receipt";
import { buildSketchBuildReceipt, dossierComponentPaths } from "@/lib/gen/verify/sketch-parts";
import { readSketchBuildReceipt, sketchReceiptPart } from "@/lib/gen/verify/sketch-receipt";
import { withOpeningImageSelection } from "@/lib/gen/build-spec/design-plan";
import { materializedOpeningImage } from "@/lib/gen/post-process/stock-photo-sources";
import {
  ChangeNotAppliedError,
  CustomerFormReplacementScopeError,
  PartialFileOutputError,
  RegistryBlockUnverifiedError,
} from "./errors";
import { runFinalizeFastPath } from "./fast-path";
import { resolveImportedRepoMode } from "./preflight-phase";
import { getDossierById } from "@/lib/gen/dossiers/registry";
import { selectDossiersForRequest } from "@/lib/gen/dossiers/select";
import {
  resolveDossierIdsPresentInVersion,
  resolveDossiersPresentInVersion,
} from "@/lib/gen/dossiers/version-presence";
import type { DossierEntry } from "@/lib/gen/dossiers/types";
import type { GenerationFinalizeInput } from "@/lib/gen/generation-input-package";
import { countUnfulfilledStructuralEdits } from "@/lib/gen/context/structural-edits";
import { readProviderContractsFromSnapshot } from "@/lib/gen/orchestration-snapshot";
import { resolveExistingDossierCorePlan } from "@/lib/gen/contract/provider-compatibility";
import { detectProjectProviderEvidence } from "@/lib/gen/contract/project-provider-evidence";
import { getPreGenerationContractsConfigFromManifest } from "@/lib/ai-models/load-manifest";
import { resolveFinalizePathPolicy } from "./policy";
import { runAutofixPrePhase, runUrlExpandPhase, summarizeAutofixFixers } from "./pre-phases";
import {
  buildAndPersistPreflightLogs,
  maybeFailVersionVerification,
  persistGenerationLog,
  persistOrchestrationSnapshot,
  pruneStaleLogsIfCleanRepair,
} from "./persist-side-effects";
import { persistTelemetryRecord } from "./persist-telemetry";
import {
  buildTurnSummaryReceipt,
  composePersistedAssistantContent,
  describeRevertedChange,
  parseTurnSummaryFiles,
} from "../turn-summary";
import { VERIFIER_LLM_UNAVAILABLE_FINDING_ID } from "@/lib/gen/verify/verifier-pass";
import {
  attachVersionToPendingUsage,
  finalizeUsageRunId,
  setLlmUsageContext,
} from "@/lib/observability/llm-usage";
import { buildWarmPassTelemetry } from "./warm-pass-telemetry";
import type {
  FinalizeParams,
  FinalizeResult,
  FinalizeStepTelemetryMap,
} from "./types";

function normalizeCapabilityIds(input: unknown): string[] {
  if (!Array.isArray(input) || input.length === 0) return [];
  return Array.from(
    new Set(
      input
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean),
    ),
  );
}

function normalizeDossierIds(input: unknown): string[] {
  if (!Array.isArray(input) || input.length === 0) return [];
  return Array.from(
    new Set(
      input
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean),
    ),
  );
}

function explicitDossierIdsFromStreamMeta(
  streamMeta: Record<string, unknown> | null | undefined,
): string[] | null {
  if (!streamMeta || !Object.prototype.hasOwnProperty.call(streamMeta, "selectedDossierIds")) {
    return null;
  }
  const raw = streamMeta.selectedDossierIds;
  if (!Array.isArray(raw) || raw.some((entry) => typeof entry !== "string")) {
    throw new Error(
      "[finalize] invalid selectedDossierIds metadata: expected an array of strings",
    );
  }
  return normalizeDossierIds(raw);
}

function mapSyntaxResultToBusPhase(params: {
  status: string;
  fixerUsed: boolean;
  earlyStopReason?: string | null;
}): "fixed" | "invalid" | "gave_up" | "ok" {
  const { status, fixerUsed, earlyStopReason } = params;
  if (status === "passed") return fixerUsed ? "fixed" : "ok";
  if (status === "partial") return "fixed";
  if (earlyStopReason) return "gave_up";
  return "invalid";
}

function resolveRequestedCapabilitiesFromStreamMeta(
  streamMeta: Record<string, unknown> | null | undefined,
): string[] {
  const removed = new Set(
    normalizeCapabilityIds(streamMeta?.removedCapabilities),
  );
  const fromTopLevel = normalizeCapabilityIds(streamMeta?.requestedCapabilities);
  const briefSummary =
    streamMeta?.briefSummary &&
    typeof streamMeta.briefSummary === "object" &&
    !Array.isArray(streamMeta.briefSummary)
      ? (streamMeta.briefSummary as Record<string, unknown>)
      : null;
  const fromBriefSummary = normalizeCapabilityIds(briefSummary?.requestedCapabilities);
  const explicitCapabilities = Array.from(
    new Set([...fromBriefSummary, ...fromTopLevel]),
  ).filter((capability) => !removed.has(capability));
  if (explicitCapabilities.length > 0) return explicitCapabilities;

  const inferredCapabilities =
    streamMeta?.capabilities &&
    typeof streamMeta.capabilities === "object" &&
    !Array.isArray(streamMeta.capabilities)
      ? (streamMeta.capabilities as Record<string, unknown>)
      : null;
  if (inferredCapabilities?.needs3D === true) {
    return ["visual-3d"];
  }
  return [];
}

/**
 * Wave 6 verbatim-restore: resolve the dossiers selected by orchestration so
 * verbatim-policy can protect Stripe/Clerk-glue from LLM rewrites at merge.
 *
 * Primary path: an own `selectedDossierIds` array from orchestration meta is
 * authoritative, including [] and valid ids that no longer exist. Legacy
 * fallback replays requested-capabilities only when the property is absent.
 */
export function resolveSelectedDossiersFromStreamMeta(
  streamMeta: Record<string, unknown> | null | undefined,
): DossierEntry[] {
  const removed = new Set(
    normalizeCapabilityIds(streamMeta?.removedCapabilities),
  );
  const explicitDossierIds = explicitDossierIdsFromStreamMeta(streamMeta);
  if (explicitDossierIds !== null) {
    return explicitDossierIds
      .map((id) => getDossierById(id))
      .filter(
        (entry): entry is DossierEntry =>
          entry !== null && !removed.has(entry.capability.toLowerCase()),
      );
  }

  const capabilities = resolveRequestedCapabilitiesFromStreamMeta(streamMeta);
  if (capabilities.length === 0) return [];
  try {
    const selection = selectDossiersForRequest({ requestedCapabilities: capabilities });
    return selection.selected.map((s) => s.entry);
  } catch (err) {
    console.warn("[finalize] resolveSelectedDossiersFromStreamMeta failed:", err);
    // Telemetri: tyst-fail till [] gör att verbatim-policy de facto blir
    // avstängd för denna körning. Operativt vill vi spåra om det blir vanligt.
    devLogAppend("in-progress", {
      type: "verbatim_policy_dossier_resolution_failed",
      capabilitiesCount: capabilities.length,
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

export function resolveFinalizeDossierContext(
  streamMeta: Record<string, unknown> | null | undefined,
  generationInput?: GenerationFinalizeInput,
): {
  selectedDossiers: DossierEntry[];
  requestedCapabilities: string[];
  selectedDossierIds: string[] | undefined;
} {
  const hasExplicitSelection =
    !!generationInput ||
    (!!streamMeta && Object.prototype.hasOwnProperty.call(streamMeta, "selectedDossierIds"));
  const removed = new Set(generationInput?.removedCapabilities ?? []);
  const selectedDossiers = generationInput
    ? (generationInput.dossierSelection?.selected ?? [])
        .map((selected) => selected.entry)
        .filter((entry) => !removed.has(entry.capability.toLowerCase()))
    : resolveSelectedDossiersFromStreamMeta(streamMeta);
  if (hasExplicitSelection) {
    return {
      selectedDossiers,
      requestedCapabilities: Array.from(
        new Set(selectedDossiers.map((entry) => entry.capability.toLowerCase())),
      ),
      selectedDossierIds: selectedDossiers.map((entry) => entry.id),
    };
  }
  return {
    selectedDossiers,
    requestedCapabilities: resolveRequestedCapabilitiesFromStreamMeta(streamMeta),
    selectedDossierIds: undefined,
  };
}

export function resolveRemovedDossiersFromStreamMeta(
  streamMeta: Record<string, unknown> | null | undefined,
  previousFiles: ReadonlyArray<{ path?: unknown }> | null | undefined,
  generationInput?: GenerationFinalizeInput,
): DossierEntry[] {
  const removedCapabilities = new Set(
    generationInput
      ? generationInput.removedCapabilities ?? []
      : normalizeCapabilityIds(streamMeta?.removedCapabilities),
  );
  if (removedCapabilities.size === 0) return [];

  const explicit = (generationInput
    ? generationInput.removedDossierIds ?? []
    : normalizeDossierIds(streamMeta?.removedDossierIds))
    .map((id) => getDossierById(id))
    .filter(
      (entry): entry is DossierEntry =>
        entry !== null &&
        removedCapabilities.has(entry.capability.toLowerCase()),
    );
  if (generationInput || explicit.length > 0) return explicit;

  return resolveDossiersPresentInVersion(previousFiles ?? [])
    .map((selected) => selected.entry)
    .filter((entry) =>
      removedCapabilities.has(entry.capability.toLowerCase()),
    );
}

export function resolveExistingDossierCoreFromStreamMeta(
  streamMeta: Record<string, unknown> | null | undefined,
  previousFiles: Parameters<typeof detectProjectProviderEvidence>[0],
  generationInput?: GenerationFinalizeInput,
) {
  const removedDossiers = resolveRemovedDossiersFromStreamMeta(
    streamMeta,
    previousFiles,
    generationInput,
  );
  const corePlan = resolveExistingDossierCorePlan({
    contracts: generationInput
      ? generationInput.preGenerationContracts.contracts.integrations
      : readProviderContractsFromSnapshot(streamMeta),
    projectFiles: previousFiles,
    projectProviderEvidence: detectProjectProviderEvidence(
      previousFiles,
      getPreGenerationContractsConfigFromManifest().providerRules,
    ),
    removedDossierIds: new Set(removedDossiers.map((dossier) => dossier.id)),
    removedCapabilities: new Set(
      generationInput
        ? generationInput.removedCapabilities ?? []
        : normalizeCapabilityIds(streamMeta?.removedCapabilities),
    ),
  });
  return { ...corePlan, removedDossiers };
}

/**
 * Building blocks the chat receipt may name for this turn.
 *
 * A selection is not a change. Capabilities can only grow across follow-ups,
 * so a block selected once stays selected on every later turn — and the
 * receipt used to say "Jag lade till byggblocket …" each time, also for a
 * block the site never contained (prod chat 92c84c88, five turns in a row).
 *
 * On a follow-up the receipt therefore names a block only when its files are
 * in this version and were not in the previous one. The first build still
 * names what was selected: there the sentence is "Den använder …".
 */
export function resolveTurnSummaryDossierLabels(input: {
  isFollowUp: boolean;
  selectedDossiers: ReadonlyArray<{ id: string; label: string }>;
  files: ReadonlyArray<{ path: string }>;
  previousFiles: ReadonlyArray<{ path?: unknown }> | null;
}): string[] {
  const previousPaths = (input.previousFiles ?? []).flatMap((file) =>
    typeof file.path === "string" ? [file.path] : [],
  );
  if (!input.isFollowUp || previousPaths.length === 0) {
    return input.selectedDossiers.map((dossier) => dossier.label);
  }
  const presentBefore = new Set(resolveDossierIdsPresentInVersion(previousPaths));
  const presentNow = new Set(resolveDossierIdsPresentInVersion(input.files.map((file) => file.path)));
  return input.selectedDossiers
    .filter((dossier) => presentNow.has(dossier.id) && !presentBefore.has(dossier.id))
    .map((dossier) => dossier.label);
}

export async function finalizeAndSaveVersion(
  params: FinalizeParams,
): Promise<FinalizeResult> {
  const finalizePipelineStartedAt = Date.now();
  const {
    accumulatedContent,
    chatId,
    model,
    resolvedTier,
    originalPrompt,
    buildIntent,
    urlMap,
    startedAt,
    runAutofix = true,
    tokenUsage,
    logNote,
    previousFiles,
    previousVersionId,
    previousSelectedDossierEnvKeys,
    onProgress,
    orchestrationStreamMeta,
    generationInput,
    repairPassIndex = 0,
    targetVersionId,
    lifecycleParentVersionId,
    willRunQualityGate = false,
    qualityGatePlanned = false,
  } = params;
  const { buildSpec, routePlan, orchestrationContract, resolvedScaffold, lineageHash } =
    generationInput ?? params;
  const registryBlock = generationInput?.acceptedRegistryBlock;
  const canReplaceForm = previousFiles?.length && originalPrompt && !targetVersionId && !registryBlock;
  const decidedFormEdit = canReplaceForm && previousVersionId && isVersionSnapshotRevision(params.previousFilesRevision)
    ? resolveContactFormEdit(originalPrompt, generationInput?.customerIntent)
    : undefined;
  const legacyFormOrder = !decidedFormEdit && canReplaceForm && isExclusiveHomepageContactFormOrder(originalPrompt);
  const formReplacement = canReplaceForm && (decidedFormEdit || legacyFormOrder)
    ? prepareCustomerFormReplacement(originalPrompt, previousFiles, decidedFormEdit)
    : null;
  if (legacyFormOrder && !formReplacement) {
    throw new CustomerFormReplacementScopeError();
  }
  if (previousFiles?.length && !formReplacement?.canonicalFile) {
    // Autofix can reserialize only closed fences and lose a truncated new file.
    const unclosedFile = findUnclosedCodeProjectFile(accumulatedContent);
    if (unclosedFile) {
      throw new PartialFileOutputError(chatId, resolvedScaffold?.id ?? null,
        [`${unclosedFile}: unclosed file fence`]);
    }
  }
  // Modern calls use the selected entries directly. Only older calls without
  // the package normalize/replay metadata here, before autofix or persistence.
  const dossierContext = resolveFinalizeDossierContext(
    orchestrationStreamMeta,
    generationInput,
  );
  const requestedCapabilities = dossierContext.requestedCapabilities;
  const orchestrationSelectedDossierIds = dossierContext.selectedDossierIds;
  // A decided null variant is authoritative too; metadata is legacy-only.
  const orchestrationVariantId =
    generationInput
      ? generationInput.variantId
      : typeof orchestrationStreamMeta?.variantId === "string" &&
          orchestrationStreamMeta.variantId.trim().length > 0
        ? orchestrationStreamMeta.variantId
        : null;

  const finalizePath = resolveFinalizePathPolicy({
    buildSpec,
    resolvedTier,
    repairPassIndex,
    originalPrompt,
    accumulatedContent,
  });
  const latencyBudgetKind: "init" | "followup" =
    buildSpec?.generationMode === "followUp" || Boolean(targetVersionId)
      ? "followup"
      : "init";
  const repairScopeId = [
    targetVersionId ?? lineageHash ?? chatId,
    repairPassIndex > 0 ? `repair-${repairPassIndex}` : "root",
  ].join(":");
  let telemetryRecordId: string | null = null;
  const finalizeStepTelemetry: FinalizeStepTelemetryMap = {};
  const resolveStepDurationMs = (step: OwnEnginePostStreamPhaseId): number => {
    const duration = finalizeStepTelemetry[step]?.durationMs;
    return typeof duration === "number" && Number.isFinite(duration) ? duration : 0;
  };

  devLogAppend("in-progress", {
    type: "finalize.pipeline",
    chatId,
    phases: OWN_ENGINE_POST_STREAM_PIPELINE.map((p) => p.id),
    repairPassIndex,
    finalizePath: finalizePath.runDeepPath ? "full" : "light",
    finalizePathReason: finalizePath.reason,
  });
  // Same wall-clock as meta.streamMs below (engine start → finalize start).
  // Keep both expressions identical — Prometheus `codegen` phase and telemetry
  // `streamMs` are two names for one measurement.
  recordPhaseDuration(
    "codegen",
    Math.max(0, finalizePipelineStartedAt - startedAt),
    { kind: latencyBudgetKind },
  );

  // 1. URL expansion — runs before autofix so {{MEDIA_N}} aliases inside
  // import paths are rewritten to real URLs before any deterministic
  // import rewriting (F2 SDK guard, bare-import resolver) inspects them.
  let contentForVersion = runUrlExpandPhase({
    accumulatedContent: formReplacement?.canonicalFile ? serializeCodeProject([formReplacement.canonicalFile]) : accumulatedContent,
    urlMap,
    onProgress,
    stepTelemetry: finalizeStepTelemetry,
  });

  let preparedRegistrySection: PreparedRegistrySection | null = null;
  if (registryBlock) {
    const page = parseCodeProject(contentForVersion).files.find((file) => file.path === registryBlock.pagePath);
    const basePage = previousFiles?.find((file) => file.path === registryBlock.pagePath);
    preparedRegistrySection = page && basePage && previousFiles
      ? prepareRegistrySection(registryBlock, basePage.content, page.content, {
          files: previousFiles,
          uiParts: registryBlock.previousRegistrySourceParts,
        })
      : null;
    if (!page || !preparedRegistrySection) throw new RegistryBlockUnverifiedError("section");
    contentForVersion = serializeCodeProject([{ ...page, content: preparedRegistrySection.content }, ...registryBlock.files]);
  }

  // One imported-repo decision for the whole run, made before the first
  // autofix: the model may re-emit an imported repo's package.json, which must
  // stay verbatim here, in validateAndFix and in preflight.
  const importedRepoMode = await resolveImportedRepoMode({ chatId, previousFiles });

  // 2. Autofix — operates on URL-expanded content.
  // idempotent: validateAndFix downstream is told to skip its initial mechanical
  // pass (alreadyMechanicallyFixed: true) since nothing between here and there
  // mutates contentForVersion.
  const autofixPhase = await observePhase(
    { phase: "autofix", kind: latencyBudgetKind },
    () =>
      runAutofixPrePhase({
        runAutofix,
        contentForVersion,
        chatId,
        model,
        requestedCapabilities,
        selectedDossierIds: orchestrationSelectedDossierIds,
        buildSpec,
        resolvedScaffold,
        resolvedTier,
        variantId: orchestrationVariantId,
        lookFontPair: generationInput?.lookFontPair,
        builtSdkModules: collectBuiltTier3SdkModules(previousFiles ?? []),
        verbatimRepo: importedRepoMode,
        onProgress,
        stepTelemetry: finalizeStepTelemetry,
      }),
  );
  contentForVersion = autofixPhase.contentForVersion;
  const autofixSucceeded = autofixPhase.autofixSucceeded;
  const {
    autoFixOutcome,
    autoFixFixCount,
    autoFixWarningCount,
    autoFixDependencyCount,
    autoFixRisk,
    autoFixFixers,
    previewBlockingWarnings,
  } = autofixPhase;

  // Wave 6 verbatim-restore + Fas 0 telemetri: resolve the dossiers selected
  // by orchestration ONCE, so the exact same set drives both the verbatim
  // merge-policy (fast path) and the telemetry record (`meta.selectedDossierIds`).
  const selectedDossiers = dossierContext.selectedDossiers;
  const existingCorePlan = resolveExistingDossierCoreFromStreamMeta(
    orchestrationStreamMeta,
    previousFiles ?? [],
    generationInput,
  );
  const { removedDossiers } = existingCorePlan;
  const structuralEdits = formReplacement ? [formReplacement.edit]
    : previousFiles?.length ? (generationInput?.customerIntent?.structuralEdits ?? [])
      .flatMap((edit) => edit.contactLinks && originalPrompt ? readCustomerStructuralEditForPrompt(edit, originalPrompt) ?? [] : [edit]) : [];
  const focusedIllustration = previousFiles?.length && originalPrompt ? readFocusedIllustration(originalPrompt) : undefined;
  // FOTO: the campaign's first build only, never a version with a base or an
  // in-place repair: the draft's opening leads and its photo files go along.
  const campaignFirstBuild = generationInput?.campaignFirstBuild === true && !previousFiles?.length && !targetVersionId;
  const campaignDraftPhotos = campaignFirstBuild ? generationInput?.campaignDraftPhotos ?? [] : [];
  // L4 PR F: the sketch build's first version carries `lib/site-effects.ts` as frozen; a follow-up keeps its base's.
  const campaignPin = campaignFirstBuild && generationInput?.campaignEffects;
  const sketchPinnedFiles = !previousFiles?.length && !targetVersionId
    ? (generationInput?.sketchBuild?.pinnedFiles ?? (campaignPin ? [campaignPin] : [])).map(({ path, content }) => ({ path, content }))
    : [];

  // 3–4. Fast path: validate syntax → materialize images → verifier →
  // parse/merge/preflight (with scaffold-retry + partial-file repair).
  const {
    contentForVersion: fastPathContent,
    syntaxResult,
    filesJson,
    preflightResult,
    preflightIssues,
    preflightFileCount,
    previewBlockingReason,
    finalizedFilesForPreview,
    scaffoldRetry,
    verifierBlockingFindings,
    rejectedShrinks,
    rejectedStructural,
    selectedDossierEnvKeys,
    crossFileStubs,
    repairLedger,
    stepTelemetry: fastPathStepTelemetry,
    pinnedFiles: pinnedFileOutcomes,
  } = await runFinalizeFastPath({
    chatId,
    imageGenerations: generationInput?.imageGenerations === true,
    ...(params.openingAiImage && { openingAiImage: params.openingAiImage }),
    model,
    resolvedTier,
    originalPrompt,
    buildIntent,
    buildSpec,
    resolvedScaffold,
    routePlan,
    orchestrationContract,
    previousFiles,
    ...(formReplacement ? { formReplacement } : {}),
    ...(structuralEdits.length ? { structuralEdits } : {}),
    ...(focusedIllustration && { focusedIllustration }),
    previousVersionId,
    previousSelectedDossierEnvKeys,
    onProgress,
    contentForVersion,
    finalizePath,
    repairPassIndex,
    alreadyMechanicallyFixed: autofixSucceeded,
    autoFixRisk,
    requestedCapabilities,
    willRunQualityGate,
    qualityGateChecksIncludesTypecheck:
      willRunQualityGate && postFinalizeQualityGateIncludesTypecheck(buildSpec),
    // Wave 7 R2 guard: stark signal för warm-tsc-skip. Utan denna = kör
    // warm-tsc ändå. Se fast-path.ts för motivering.
    qualityGatePlanned,
    // Wave 6 verbatim-restore — tråda in faktiska valda dossiers så
    // applyDossierVerbatimPolicy kan skydda Stripe/Clerk/Sentry-glue
    // från tyst korruption när LLM omformar verbatim-filer.
    selectedDossiers,
    preservedDossiers: existingCorePlan.preservedDossiers,
    removedDossiers,
    repairScopeId,
    importedRepoModeHint: importedRepoMode,
    ...(generationInput?.businessFacts && { businessFacts: generationInput.businessFacts }),
    ...(campaignFirstBuild && { campaignFirstBuild }),
    ...(campaignDraftPhotos.length > 0 && { campaignDraftPhotos }),
    ...(sketchPinnedFiles.length > 0 && { pinnedFiles: sketchPinnedFiles }),
  });
  contentForVersion = fastPathContent;
  // L4 PR F: what the version carries of the pinned files; the receipt (PR G) reads `pinnedFileOutcomes`.
  if (pinnedFileOutcomes?.length) {
    devLogAppend("in-progress", { type: "sketch.pinned", chatId, pinned: pinnedFileOutcomes,
      ...(generationInput?.sketchBuild && { preparation: generationInput.sketchBuild.preparation }) });
  }
  // Post-merge lane (`repairGeneratedFiles` in finalize-preflight) previously
  // only reached the ephemeral devLog — invisible in prod telemetry, so a
  // post-merge fixer that mutated persisted files could not be traced
  // afterwards (layout-provider-fixer, prod chat e8bd3ba6 2026-08-01). Merge
  // its per-fixer summary into the durable `meta.autofix.fixers` surface.
  // Note: `fixCount`/risk counters intentionally stay Normalize-lane-only so
  // the verifier trigger semantics are unchanged.
  const allAutoFixFixers = [
    ...autoFixFixers,
    ...summarizeAutofixFixers(preflightResult.postMergeFixes ?? []),
  ];
  const effectiveVerifierBlockingFindings = [
    ...previewBlockingWarnings.map((warning) => ({
      id: "autofix-preview-blocking",
      detail: warning,
    })),
    ...verifierBlockingFindings,
  ];
  const verifierBlocked = effectiveVerifierBlockingFindings.length > 0;
  const previewHasBuildBreakingFindings = hasBuildBreakingVerifierFindings(effectiveVerifierBlockingFindings);
  const verifierGatesVerification = buildSpec?.stage === "integrations"
    ? verifierBlocked : previewHasBuildBreakingFindings;
  const scaffoldSelection =
    orchestrationStreamMeta?.scaffoldSelection &&
    typeof orchestrationStreamMeta.scaffoldSelection === "object"
      ? (orchestrationStreamMeta.scaffoldSelection as Record<string, unknown>)
      : null;
  Object.assign(finalizeStepTelemetry, fastPathStepTelemetry);
  recordPhaseDuration("syntax-validate", resolveStepDurationMs("validate_syntax"), {
    kind: latencyBudgetKind,
  });
  // Skipped steps (light path) resolve to 0 ms — they contributed nothing to
  // wall-clock. Per-run status ("done" | "skipped" | …) lives in JSONB meta
  // (`postStreamSteps`), same pattern as syntax-validate / preflight.
  recordPhaseDuration(
    "materialize_images",
    resolveStepDurationMs("materialize_images"),
    { kind: latencyBudgetKind },
  );
  recordPhaseDuration("preflight", resolveStepDurationMs("parse_merge_preflight"), {
    kind: latencyBudgetKind,
  });

  // 5–6. Persist assistant + version atomically after merge/preflight.
  // When targetVersionId is set (autofix / repair), update existing version in-place
  // instead of minting a new version number.
  const persistStartedAt = Date.now();
  const thinkingForPersist =
    typeof params.accumulatedThinking === "string" && params.accumulatedThinking.length > 0
      ? params.accumulatedThinking
      : null;
  // Våg 2 + dossier-env rehydrering: keys from this-round dossiers unioned
  // with the previous version (see resolveDossierEnvScopeForFinalize).
  // Threaded into the first preview boot (FinalizeResult) AND persisted on
  // the version row so the next follow-up inherits the same scope.
  // Plain-language account for the chat message only. `contentForVersion`
  // and `filesJson` stay the repaired files. Prefer prose that still sits on
  // the rebuilt text; otherwise recover an adequate explanation from the raw
  // stream. Keep merge and verifier outcomes alongside any explanation, and
  // keep a trailing stream warning once (Bugbot on #1292).
  const turnSummaryFiles = parseTurnSummaryFiles(filesJson);
  const designPlan = withOpeningImageSelection(
    buildSpec?.designPlan,
    materializedOpeningImage(turnSummaryFiles, buildSpec?.designPlan?.imagery?.opening),
  );
  if (formReplacement && previousFiles) {
    const drift = customerFormReplacementDrift(formReplacement, previousFiles, turnSummaryFiles);
    if (drift.length) {
      warnLog("engine", "Prepared contact form replacement drifted before persistence", { chatId, paths: drift });
      throw new CustomerFormReplacementScopeError();
    }
  }
  const acceptedRegistrySource = registryBlock
    ? verifyAcceptedRegistrySource(registryBlock, turnSummaryFiles, buildSpec?.designPlan?.revision,
      preparedRegistrySection, designPlan?.revision, previousFiles)
    : null;
  if (registryBlock && !acceptedRegistrySource) {
    throw new RegistryBlockUnverifiedError("result");
  }
  const retainedOnePageRoutes = previousFiles?.length ? [] : findRetainedOnePageRoutes(
    routePlan, extractAppRoutePathsFromFilePaths(turnSummaryFiles.map(({ path }) => path)),
  );
  const focusedOutcome = focusedIllustration && previousFiles
    ? assessFocusedIllustration(focusedIllustration, previousFiles, turnSummaryFiles) : undefined;
  // L4 PR G: a follow-up's change to the effect list was put back (the base's file is pinned).
  const siteEffectsKept = Boolean(previousFiles?.length) && Boolean(pinnedFileOutcomes?.some((outcome) => outcome.restored));
  const useSavedFilesForReceipt = Boolean(focusedIllustration || rejectedStructural?.length);
  let savedChanges = contentForVersion;
  if (useSavedFilesForReceipt) {
    const previousByPath = new Map(previousFiles?.map(({ path, content }) => [path, content]));
    const savedFiles = parseStoredCodeFilesJson(filesJson) ?? [];
    savedChanges = serializeCodeProject(savedFiles.filter(({ path, content }) => previousByPath.get(path) !== content));
  }
  const { content: contentForMessage, turnSummary } = composePersistedAssistantContent({
    rawContent: accumulatedContent,
    rebuiltContent: savedChanges,
    useModelProse: !formReplacement && !useSavedFilesForReceipt,
    ...buildTurnSummaryReceipt({
      generationMode: buildSpec?.generationMode === "followUp" || focusedIllustration ? "followUp" : "init",
      repairPassIndex,
      userPrompt: originalPrompt ?? null,
      replacedContactFormRoute: formReplacement?.route,
      files: turnSummaryFiles,
      previousFiles: previousFiles ?? null,
      plannedRoutes: routePlan?.routes ?? null,
      suggestedPages: routePlan?.suggestedPages ?? null,
      dossierLabels: resolveTurnSummaryDossierLabels({
        isFollowUp: buildSpec?.generationMode === "followUp",
        selectedDossiers,
        files: turnSummaryFiles,
        previousFiles: previousFiles ?? null,
      }),
      autofixFixCount: autoFixFixCount,
      rejectedShrinks,
      rejectedStructural,
      unfulfilledStructuralEdits: countUnfulfilledStructuralEdits(previousFiles ?? [], turnSummaryFiles, structuralEdits),
      focusedIllustration: focusedOutcome,
      // D2: the turn's functions fell to the safe default (build-session meta).
      capabilitiesNotAdded: Boolean(orchestrationStreamMeta?.interpretationFallback),
      previewBlocked: Boolean(previewBlockingReason),
      // L4 PR G: a follow-up's change to the effect list was put back (the base's file is pinned): say so.
      siteEffectsKept,
      // "The review could not run" is not something it found: leave that
      // marker out, or a provider hiccup reads as a defect in the site.
      unresolvedFindings: [
        ...effectiveVerifierBlockingFindings.filter((finding) => finding.id !== VERIFIER_LLM_UNAVAILABLE_FINDING_ID),
        ...retainedOnePageRoutes.map((path) => ({
          id: "one-page-route-retained",
          detail: describeRetainedOnePageRoute(path),
        })),
      ],
    }),
  });
  // Ägarbeslut 2026-12-10: when the guards reverted every file of a follow-up,
  // the version would be a copy of its base. Save only the receipt; no new
  // version, no charge, no postchecks. Same check as the receipt
  // (`describeRevertedChange`). Never on a repair of an existing version
  // (`targetVersionId`) or on a first build. The pin of the base's effect
  // list is such a guard too: a follow-up whose only change was to
  // `lib/site-effects.ts` saves no copy of its base.
  const changeNotApplied = !targetVersionId && repairPassIndex === 0 &&
    buildSpec?.generationMode === "followUp" &&
    ((rejectedShrinks?.length ?? 0) > 0 || (rejectedStructural?.length ?? 0) > 0 || siteEffectsKept)
    ? describeRevertedChange({ files: turnSummaryFiles, previousFiles, rejectedShrinks, rejectedStructural, siteEffectsKept })
    : null;
  if (changeNotApplied) {
    const receiptMessage = await chatRepo.addMessage(chatId, "assistant", contentForMessage);
    // The run's LLM calls stay in `llm_usage` with this chat and the run's
    // claim key, and without a version: tied to the base they would be
    // settled into the base version's bill.
    await chatRepo.logGeneration(chatId, model, { prompt: tokenUsage?.prompt, completion: tokenUsage?.completion },
      Date.now() - startedAt, false, `change_not_applied: ${changeNotApplied.reason}`).catch((error: unknown) => {
      warnLog("engine", "Could not persist change-not-applied generation log", {
        chatId, message: error instanceof Error ? error.message : "unknown",
      });
    });
    throw new ChangeNotAppliedError({
      chatId,
      messageId: receiptMessage.id,
      reason: changeNotApplied.reason,
      turnSummary: turnSummary ?? null,
      baseVersionId: previousVersionId ?? null,
    });
  }
  // L4 PR G: the sketch receipt on the version's message: each promised part,
  // effect and clicked function against the saved files. Static, no model,
  // never throws (`buildSketchBuildReceipt`); it decides nothing about the build.
  // Only a new version: an in-place repair runs without `sketchBuild` and gets
  // the replaced message's receipt checked again by the writer (`versions.ts`).
  const sketchBuild = targetVersionId ? undefined : generationInput?.sketchBuild;
  const sketchReceiptParts = sketchBuild ? [sketchReceiptPart(buildSketchBuildReceipt({
    files: turnSummaryFiles,
    build: sketchBuild,
    pinned: pinnedFileOutcomes,
    functions: () => [...new Set([
      ...selectedDossiers.map((entry) => entry.id),
      ...sketchBuild.expect.parts.flatMap((part) => (part.dossierId ? [part.dossierId] : [])),
    ])].flatMap((id) => {
      const entry = selectedDossiers.find((selected) => selected.id === id) ?? getDossierById(id);
      return entry ? [{ id, label: entry.label, componentPaths: dossierComponentPaths(entry) }] : [];
    }),
  }))] : null;
  const { message: assistantMsg, version: initialVersion } = targetVersionId
    ? await chatRepo.addAssistantMessageAndUpdateExistingVersion(
        chatId,
        targetVersionId,
        contentForMessage,
        filesJson,
        {
          thinking: thinkingForPersist,
          // COALESCE-backfill: a repair never rewrites an existing selection,
          // but a legacy NULL row gets this run's keys so later restarts keep
          // the F2 mock-seed.
          selectedDossierEnvKeysBackfill:
            selectedDossierEnvKeys.length > 0 ? selectedDossierEnvKeys : null,
        },
      )
    : await chatRepo.addAssistantMessageAndCreateDraftVersion(chatId, contentForMessage, filesJson, {
        lifecycleStage: buildSpec?.stage === "integrations" ? "integrations" : "design",
        parentVersionId: lifecycleParentVersionId ?? null,
        ...(previousVersionId ? { sourceVersionId: previousVersionId } : {}),
        ...(params.previousFilesRevision ? { sourceFilesRevision: params.previousFilesRevision } : {}),
        ...(formReplacement && decidedFormEdit && { contactFormEdit: formReplacement.edit }),
        ...(orchestrationStreamMeta?.instructionDossierIds || orchestrationStreamMeta?.removedCapabilities
          ? {
              instructionDossierSelection: {
                selectedIds: orchestrationStreamMeta.instructionDossierIds,
                removedCapabilities: orchestrationStreamMeta.removedCapabilities,
              },
            }
          : {}),
        thinking: thinkingForPersist,
        confirmedHeroOrder: generationInput?.confirmedHeroOrder,
        ...(acceptedRegistrySource && { acceptedRegistrySource }),
        ...(sketchReceiptParts && { uiParts: sketchReceiptParts }),
        ...(designPlan && { designPlan }),
        // Null when empty — the column means "no dossier declared env keys".
        selectedDossierEnvKeys: selectedDossierEnvKeys.length > 0 ? selectedDossierEnvKeys : null,
        // Only normal NEW typed finalize. Quick-edit uses its separate writer
        // (edit_kind=quick_edit); versions.ts also rejects that actual DB provenance.
        finalizeBootstrap: !targetVersionId && repairPassIndex === 0 && generationInput && buildSpec ? {
          source: "trusted_new_finalize",
          scopeId: repairScopeId,
          buildSpec,
          finalize: repairLedger.exportInvocations(chatId, repairScopeId),
          verifierGatesVerification,
          previewHasBuildBreakingFindings,
          willRunQualityGate,
          qualityGatePlanned,
          materializeImages: generationInput.materializeImages === true,
          preflight: { preflightIssues, preflightFileCount, previewBlockingReason,
            previewStart: preflightResult.previewStart,
            finalizedPreviewFileCount: finalizedFilesForPreview.length,
            scaffoldRetry, routePlan, scaffoldSelection },
        } : undefined,
      });
  let version = initialVersion;
  const savedSketchReceipt = readSketchBuildReceipt(assistantMsg.ui_parts);
  const finalizeRunId = repairPassIndex > 0 ? `repair-${repairPassIndex}` : undefined;
  // Nu finns versionen — knyt resten av körningens LLM-anrop (verifier,
  // RepairGate) till den, och efterstämpla de som redan hunnit köra utan
  // versionsid (brief, scaffold-embeddings, klassificeraren).
  // `llm_usage.run_id` is the run's own id (SM-173); `finalizeRunId` stays the bus's pass label.
  setLlmUsageContext({ chatId, versionId: version.id, runId: finalizeUsageRunId(repairPassIndex) });
  attachVersionToPendingUsage(chatId, version.id);
  devLogAppend("in-progress", {
    type: "version.created",
    chatId,
    versionId: version.id,
    repairPassIndex,
    lineageHash: lineageHash ?? null,
  });

  // OMTAG-06: stamp a run on the bus. The first pass uses the default
  // `root` run; every repair pass gets a distinct runId so the
  // per-version `.runs.json` index can list them in order. This is
  // also what fixes the old "2 events in repair vs 30 in original"
  // flush-bug — every event now lives under a stable run folder.
  if (repairPassIndex === 0) {
    emitBusEvent({
      t: "version.started",
      versionId: version.id,
      chatId,
      generationKind: targetVersionId ? "followup" : "create",
      model,
      scaffoldId: resolvedScaffold?.id ?? null,
    });
  } else {
    emitBusEvent({
      t: "version.repair.started",
      versionId: version.id,
      chatId,
      runId: finalizeRunId,
      reason: "finalize-repair-pass",
      trigger: "manual",
    });
    emitBusEvent({
      t: "version.repair.passIndex",
      versionId: version.id,
      chatId,
      runId: finalizeRunId,
      passIndex: repairPassIndex,
    });
  }

  emitBusEvent({
    t: "version.autofix.result",
    versionId: version.id,
    chatId,
    runId: finalizeRunId,
    fixes: autoFixFixCount,
    warnings: autoFixWarningCount,
    dependencies: autoFixDependencyCount,
    outcome: autoFixOutcome,
    safeFixCount: autoFixRisk.safeFixCount,
    riskyFixCount: autoFixRisk.riskyFixCount,
    riskyFixerIds: autoFixRisk.riskyFixerIds,
    previewBlockingWarnings: previewBlockingWarnings.length,
    fixers: allAutoFixFixers,
  });
  emitBusEvent({
    t: "version.syntax.pass",
    versionId: version.id,
    chatId,
    runId: finalizeRunId,
    pass: syntaxResult.passes,
    errors: syntaxResult.errorsAfter,
    phase: mapSyntaxResultToBusPhase({
      status: syntaxResult.status,
      fixerUsed: syntaxResult.fixerUsed,
      earlyStopReason: syntaxResult.earlyStopReason,
    }),
    result: syntaxResult.status,
    fixerUsed: syntaxResult.fixerUsed,
    fixerImproved: syntaxResult.fixerImproved,
    mechanicalFixes: syntaxResult.mechanicalFixCount,
    llmFixes: syntaxResult.llmFixCount,
    tscRan: syntaxResult.tsc?.ran === true,
  });

  await persistOrchestrationSnapshot({
    chatId,
    versionId: version.id,
    filesJson,
    orchestrationStreamMeta,
    lineageHash,
    buildIntent,
  });

  const {
    preflightErrors,
    preflightWarnings,
    hasVerificationBlockingPreflightErrors,
    hasPreviewBlockingPreflightErrors,
    preflightFailureSummary,
  } = await buildAndPersistPreflightLogs({
    chatId,
    versionId: version.id,
    filesRevision: version.files_revision,
    preflightIssues,
    preflightFileCount,
    previewBlockingReason,
    previewStart: preflightResult.previewStart,
    finalizedPreviewFileCount: finalizedFilesForPreview.length,
    scaffoldRetry,
    routePlan,
    scaffoldSelection,
    syntaxResult,
    verifierBlockingFindings: effectiveVerifierBlockingFindings,
    repairPassIndex,
    lineageHash,
    autoFixRisk,
    autoFixFixCount,
    autoFixWarningCount,
    autoFixDependencyCount,
  });

  // Verifier-blocking findings need to actually gate the version. The
  // preflight bundle only knows about preflight errors, so we OR the verifier
  // signal in here and use the effective flag for telemetry, generation log
  // status, and `failVersionVerification` below.
  //
  // `verifierBlocked` stays the RAW "verifier produced >= 1 blocking finding"
  // signal — it still drives telemetry meta (`preflight.verifierBlocked` + the
  // finding count) and the advisory `quality-gate:verifier-blocking` logs, so
  // the verifier signal is never lost for analytics.
  //
  // What it must NOT do in F2 (design preview) is terminally fail a version
  // that renders fine just because the verifier flagged a product-quality
  // issue (e.g. `navigation-placeholder-actions`, `footer-dead-links`). Prod
  // (us-east) showed visually-OK F2 previews ending up `failed` via the
  // `diagnosticOnly` server-verify path purely from these advisory findings
  // (M#vf2). So in F2 only the render-dead / build-breaking class
  // (`undefined-jsx-symbol`, `build-breaking-missing-imports`,
  // `autofix-preview-blocking`, `TS2304/2307/2552`, ...) — already encoded in
  // `isBuildBreakingFinding` (`should-start-preview.ts`) — may gate
  // verification. F3 (integrations) stays strict: every verifier blocking
  // finding gates the row.
  const hasCurrentPreflightBlockers =
    preflightErrors.length > 0 || syntaxResult.status === "failed";
  const hasVerificationBlockingErrors =
    hasVerificationBlockingPreflightErrors || verifierGatesVerification;
  const verificationFailureSummary = verifierBlocked
    ? hasVerificationBlockingPreflightErrors
      ? `${preflightFailureSummary} Verifier reported ${effectiveVerifierBlockingFindings.length} blocking finding(s).`
      : `Verifier reported ${effectiveVerifierBlockingFindings.length} blocking finding(s).`
    : preflightFailureSummary;

  // OMTAG-06: preflight.summary now flows through the single-writer
  // event bus. The devLog-mirror subscriber (installed via the side-
  // effect import at the top of this file) re-emits the legacy
  // `preflight.summary` row for backward compat with
  // `generation-log-writer.ts` / backoffice.
  emitBusEvent({
    t: "version.preflight",
    versionId: version.id,
    chatId,
    runId: finalizeRunId,
    filesChecked: preflightFileCount,
    issueCount: preflightIssues.length,
    errorCount: preflightErrors.length,
    warningCount: preflightWarnings.length,
    verificationBlocked: hasVerificationBlockingErrors,
    previewBlocked: hasPreviewBlockingPreflightErrors,
    previewBlockingReason,
  });
  emitBusEvent({
    t: "version.saved",
    versionId: version.id,
    chatId,
    runId: finalizeRunId,
    previewBlocked: hasPreviewBlockingPreflightErrors,
    verificationBlocked: hasVerificationBlockingErrors,
    messageId: assistantMsg.id,
  });
  if (finalizeStepTelemetry.verifier?.reason === "safe_fixes_only") {
    emitBusEvent({
      t: "version.degraded",
      versionId: version.id,
      chatId,
      runId: finalizeRunId,
      kind: "verifier_skipped_safe_fixes_only",
      message:
        "Verifiering hoppades över eftersom mekanisk autofix bara gjorde säkra hygienfixar.",
      meta: {
        safeFixCount: autoFixRisk.safeFixCount,
        riskyFixCount: autoFixRisk.riskyFixCount,
        riskyFixerIds: autoFixRisk.riskyFixerIds,
        repairPassIndex,
      },
    });
  }
  // Retain the richer `verifierBlocked` / `scaffoldRetry` context in
  // devLog as a separate diagnostic entry — the projection doesn't
  // need it but the backoffice "Autofix & Kvalitet" panel reads it.
  // Deliberately named `preflight.details` (not `preflight.summary.*`)
  // so the acceptance-criteria grep for "preflight\.summary" stays
  // restricted to the legacy writer + legacy readers only.
  devLogAppend("in-progress", {
    type: "preflight.details",
    chatId,
    versionId: version.id,
    verifierBlocked,
    scaffoldRetry,
    scaffoldSelection,
  });
  onProgress?.("parse_merge_preflight", {
    phase: "done",
    durationMs: resolveStepDurationMs("parse_merge_preflight"),
    versionId: version.id,
    fileCount: preflightFileCount,
    issueCount: preflightIssues.length,
    verificationBlocked: hasVerificationBlockingErrors,
    previewBlocked: hasPreviewBlockingPreflightErrors,
  });

  await pruneStaleLogsIfCleanRepair({
    chatId,
    versionId: version.id,
    repairPassIndex,
    hasCurrentPreflightBlockers,
  });

  telemetryRecordId = await persistTelemetryRecord({
    chatId,
    versionId: version.id,
    ...(buildSpec?.initBuildChoices?.heroChoice && { assessedFilesJson: filesJson }),
    resolvedScaffold,
    scaffoldSelection,
    model,
    buildIntent,
    repairPassIndex,
    runAutofix,
    syntaxResult,
    preflightErrors,
    preflightWarnings,
    hasPreviewBlockingPreflightErrors,
    hasVerificationBlockingErrors,
    // SAJ-59: explicit so persist-telemetry can distinguish preflight-block
    // from verifier-only-block when populating `qualityGateResult`.
    hasPreflightVerificationErrors: hasVerificationBlockingPreflightErrors,
    previewBlockingReason,
    startedAt,
    // Direct stream wall-clock: engine wrapper start → finalize start.
    // Same expression as recordPhaseDuration("codegen", …) above — keep in sync.
    streamMs: Math.max(0, finalizePipelineStartedAt - startedAt),
    tokenUsage,
    preflightFileCount,
    scaffoldRetry,
    finalizePath,
    finalizeStepTelemetry,
    autoFixFixCount,
    autoFixWarningCount,
    autoFixDependencyCount,
    autoFixRisk,
    autoFixFixers: allAutoFixFixers,
    buttonContrastFindings: preflightResult.buttonContrastFindings ?? [],
    rejectedShrinks,
    rejectedStructural,
    verifierBlocked,
    verifierBlockingFindings: effectiveVerifierBlockingFindings,
    preflightIssueCount: preflightIssues.length,
    finalizedPreviewFileCount: finalizedFilesForPreview.length,
    unresolvedImportFallbackUsed: preflightResult.unresolvedImportFallbackUsed,
    buildSpec,
    resolvedTier,
    orchestrationStreamMeta,
    ...(!targetVersionId && previousVersionId && params.previousFilesRevision
      ? { customerRenderSource: { versionId: previousVersionId, filesRevision: params.previousFilesRevision } }
      : {}),
    // Fas 0 telemetri-hygien: persistera vilka dossiers som faktiskt valdes
    // för denna generation så control-stats/backoffice kan korrelera
    // fel/pass mot dossier-användning. Tom lista skrivs inte (se persist).
    selectedDossierIds: selectedDossiers.map((d) => d.id),
  });

  // 7. Log generation
  await persistGenerationLog({
    chatId,
    versionId: version.id,
    model,
    tokenUsage,
    startedAt,
    hasVerificationBlockingErrors,
    verificationFailureSummary,
    logNote,
  });

  // 2026-04-23 (showcase-bug rootfix, fas D1): only pre-commit `failed` for
  // preflight hard errors (syntax/parse/merge) — those are deterministic.
  // Verifier-LLM blocking findings alone do NOT pre-commit: server-verify
  // (with its real tsc+build) is the authority on terminal verification
  // state. This prevents the "Fel"-badge from appearing before server-verify
  // has actually confirmed anything. See docs/architecture/runtime-contracts.md (§ Versionstatus och event-bus).
  if (hasVerificationBlockingPreflightErrors) {
    const failedVersion = await maybeFailVersionVerification({
      chatId,
      versionId: version.id,
      verificationFailureSummary,
      preflightErrorsCount: preflightErrors.length,
      verifierBlockingFindingCount: effectiveVerifierBlockingFindings.length,
    });
    if (failedVersion?.id) {
      version = failedVersion;
    }
  } else if (verifierGatesVerification) {
    // Only log "pending server-verify" when the verifier signal actually gates
    // this version (F3, or F2 with a build-breaking finding). A pure F2
    // product-quality finding is advisory: it is still recorded in telemetry
    // and the `quality-gate:verifier-blocking` log, but no server-verify is
    // scheduled for it, so claiming "pending server-verify" here would be
    // misleading.
    devLogAppend("in-progress", {
      type: "preflight.version.verifier-blocked-pending-server-verify",
      chatId,
      versionId: version.id,
      verifierBlockingFindingCount: effectiveVerifierBlockingFindings.length,
    });
  }
  recordPhaseDuration("persist", Math.max(0, Date.now() - persistStartedAt), {
    kind: latencyBudgetKind,
  });

  debugLog("finalize", "Finalize pipeline complete", {
    chatId,
    versionId: version.id,
    autofix: resolveStepDurationMs("autofix"),
    urlExpand: resolveStepDurationMs("url_expand"),
    syntaxValidation: resolveStepDurationMs("validate_syntax"),
    imageMaterializationMs: resolveStepDurationMs("materialize_images"),
    verifier: resolveStepDurationMs("verifier"),
    parseMergePreflight: resolveStepDurationMs("parse_merge_preflight"),
    totalMs: Math.max(0, Date.now() - finalizePipelineStartedAt),
  });

  debugLog("engine", "Version saved via finalizeAndSaveVersion", {
    chatId,
    versionId: version.id,
    contentLen: contentForVersion.length,
    scaffold: resolvedScaffold?.id ?? null,
    previewBlocked: hasPreviewBlockingPreflightErrors,
    verificationBlocked: hasVerificationBlockingErrors,
    verifierBlocked,
  });

  return {
    version,
    messageId: assistantMsg.id,
    telemetryRecordId,
    previewUrl: null,
    tier2PreviewUrl: null,
    filesJson,
    contentForVersion,
    turnSummary,
    // The receipt as saved: from this finalize, or checked again by the repair's writer.
    ...(savedSketchReceipt && { sketchReceipt: sketchReceiptPart(savedSketchReceipt) }),
    preflight: {
      verificationBlocked: hasVerificationBlockingErrors,
      previewBlocked: hasPreviewBlockingPreflightErrors,
      issueCount: preflightIssues.length,
      errorCount: preflightErrors.length,
      warningCount: preflightWarnings.length,
      previewBlockingReason,
      primaryPreviewTarget: preflightResult.previewStart.primaryPreviewTarget,
      issueCategories: [...new Set(preflightIssues.map((issue) => issue.category))],
      previewStart: preflightResult.previewStart,
      scaffoldRetry,
      routePlan,
    },
    rejectedShrinks: rejectedShrinks ?? [],
    rejectedStructural: rejectedStructural ?? [],
    crossFileStubs: crossFileStubs ?? [],
    verifierBlockingFindings: effectiveVerifierBlockingFindings ?? [],
    // Fas 3 (RepairGate): hand the run's ledger + scope to post-finalize so
    // server-verify/build-error repair dedupe against finalize's LLM repairs.
    repairLedger,
    repairScopeId,
    warmTscSkipped: syntaxResult.tsc?.ran === false && syntaxResult.tsc.skipped === "quality_gate_planned",
    ...buildWarmPassTelemetry({
      tsc: syntaxResult.tsc,
      scaffoldId: resolvedScaffold?.id ?? null,
      isFidelity3: buildSpec?.stage === "integrations",
    }),
    ...(requestedCapabilities.length > 0 ? { requestedCapabilities } : {}),
    // Våg 2: the selected dossiers' declared env keys, so the F2 preview
    // `.env.local` can seed a stub for each and the dossier UI renders its
    // demo/mock mode. Deduped; empty when no dossier declares env vars.
    // Also persisted on the version row (see the persist step above) so
    // restarts rebuild the same surface.
    selectedDossierEnvKeys,
  };
}
