/**
 * Parse + merge + preflight phase for `runFinalizeFastPath`. Handles:
 *
 *  - `prepareGeneratedProjectCandidate` against scaffold/previous
 *  - OMTAG 1·05 scaffold-default block (missing emitted essentials)
 *  - `injectIntegrationManifestIntoFilesJson` + project env injection
 *  - `runFinalizePreflight`
 *  - Partial-file repair retry (re-parse/merge/preflight if the repair
 *    LLM produced content)
 *  - `inferScaffoldRetrySuggestion`
 *  - Content-shrink warning on follow-ups
 *
 * Split out of `finalize-version.ts` (OMTAG-03 wave-rest) — no behavior
 * change.
 */

import type { BuildIntent } from "@/lib/builder/build-intent";
import type { BuildSpec } from "@/lib/gen/build-spec";
import type { OrchestrationContract } from "@/lib/gen/orchestration-contract";
import type { ScaffoldManifest } from "@/lib/gen/scaffolds";
import { parseCodeProject, serializeCodeProject, type CodeFile } from "@/lib/gen/parser";
import { isEnvArtifactPath } from "@/lib/integrations/stub-env-filter";
import { collectBuiltTier3SdkModules } from "@/lib/integrations/tier3-sdk-deny";
import { mergeVersionFilesWithWarnings } from "@/lib/gen/version-file-merge";
import type { CanonicalModelId } from "@/lib/models/catalog";
import type { RoutePlan } from "@/lib/gen/route-plan";
import type { ScaffoldRetrySuggestion } from "@/lib/gen/scaffolds/scaffold-aware-retry";
import { inferScaffoldRetrySuggestion } from "@/lib/gen/scaffolds/scaffold-aware-retry";
import type { DossierEntry } from "@/lib/gen/dossiers/types";
import { resolveCapabilityDependencies } from "@/lib/gen/autofix/dep-completer";
import type { RepairLedger } from "@/lib/gen/autofix/llm-repair-gate";
import { warnLog } from "@/lib/utils/debug";
import { devLogAppend } from "@/lib/logging/dev-log";
import * as chatRepo from "@/lib/db/chat-repository-pg";
import { injectIntegrationManifestIntoFilesJson } from "@/lib/integrations/inject-integration-manifest";
import {
  injectProjectEnvFileIntoFilesJson,
  resolveDossierEnvScopeForFinalize,
} from "@/lib/gen/preview/project-env-file";
import {
  enforcePinnedFiles,
  mergePinnedOutcomes,
  nonTextFilePaths,
  prepareGeneratedProjectCandidate,
  resolvePinnedFiles,
  serializeProjectCandidateForVerifier,
  updateEmittedFilesAfterRepair,
  type PinnedFile,
  type PinnedFileOutcome,
} from "../finalize-merge";
import {
  assertPreservedDossierVerbatimFiles,
  capturePreservedDossierVerbatimSnapshot,
} from "@/lib/gen/dossiers/verbatim-policy";
import {
  runFinalizePreflight,
  type FinalizePreflightIssue,
} from "../finalize-preflight";
import { createFinalizeStepTelemetry } from "./step-telemetry";
import { PartialFileOutputError } from "./errors";
import {
  isPartialFileOutputIssue,
  tryRepairPartialFileOutput,
} from "./partial-file";
import type {
  FinalizePreflightResult,
  FinalizeProgressCallback,
  FinalizeStepTelemetry,
} from "./types";

function isThreeDStubLike(stub: PreflightPhaseResult["crossFileStubs"][number]): boolean {
  return (
    stub.capability === "visual-3d" ||
    /(?:3d|three|webgl|canvas|r3f|mesh|scene|duck)/i.test(
      `${stub.sourceFile}\n${stub.missingImport}\n${stub.stubFile}`,
    )
  );
}

function buildThreeDStubIssues(
  stubs: PreflightPhaseResult["crossFileStubs"],
): FinalizePreflightIssue[] {
  return stubs.filter(isThreeDStubLike).map((stub) => ({
    file: stub.sourceFile,
    severity: "error" as const,
    message: `3D component references missing local part ${stub.missingImport}; refusing null-render stub ${stub.stubFile}.`,
    category: "code_structure_failure" as const,
  }));
}

/**
 * Imported-repo detection: a chat that started from a verbatim v0-template
 * import carries edit_kind="imported_repo" on its origin version. Such a
 * follow-up must relax the scaffold-only preflight gates (home-route min
 * content, project-sanity) — an arbitrary v0 repo does not conform to the
 * own-engine scaffold contract and would otherwise be false-blocked — and its
 * manifest must stay verbatim in every autofix call of the finalize run.
 *
 * A boolean hint is a decision already made in this finalize run and is
 * latched, so autofix, verifier and persistence cannot disagree.
 */
export async function resolveImportedRepoMode(params: {
  chatId: string;
  previousFiles?: ReadonlyArray<unknown> | null;
  importedRepoModeHint?: boolean | null;
}): Promise<boolean> {
  const { chatId, previousFiles, importedRepoModeHint } = params;
  if (!previousFiles || previousFiles.length === 0) return false;
  if (typeof importedRepoModeHint === "boolean") return importedRepoModeHint;
  try {
    return await chatRepo.chatHasImportedRepoVersion(chatId);
  } catch (error) {
    // Unknown must never authorize own-engine scaffold/baseline mutation.
    // A `null` hint marks an earlier failed lookup; this single retry fails
    // closed the same way.
    devLogAppend("in-progress", {
      type: "preflight.imported-repo-lookup-failed",
      chatId,
      fallback: "imported-repo-mode",
      message: error instanceof Error ? error.message : String(error),
    });
    return true;
  }
}

export interface PreflightPhaseResult {
  contentForVersion: string;
  emittedFiles: CodeFile[];
  importedRepoMode: boolean;
  /** Earlier raw-output risk evidence cannot authorize a skip after candidate changes. */
  candidateChangedByPreflight: boolean;
  filesJson: string;
  preflightResult: FinalizePreflightResult;
  preflightIssues: FinalizePreflightIssue[];
  preflightFileCount: number;
  previewBlockingReason: string | null;
  finalizedFilesForPreview: CodeFile[];
  scaffoldRetry: ScaffoldRetrySuggestion | null;
  rejectedShrinks: Array<{ file: string; previousSize: number; newSize: number }>;
  rejectedStructural: Array<{
    file: string;
    droppedElements: Array<{ kind: string; label: string }>;
  }>;
  /**
   * Env keys used for this persist (this-round dossiers ∪ previous version).
   * Threaded to the version row so the next follow-up inherits the same scope.
   */
  selectedDossierEnvKeys: string[];
  /**
   * Cross-file imports that resolved to missing files. The checker either
   * stubs them or rewires obvious sibling-name mistakes; post-finalize
   * persists a `warning`-level diagnostics row for both cases.
   */
  crossFileStubs: Array<{
    sourceFile: string;
    missingImport: string;
    stubFile: string;
    rewireTarget?: string;
    rewireImportSpec?: string;
    dossierId?: string;
    capability?: string;
  }>;
  stepTelemetry: FinalizeStepTelemetry;
  /** L4 PR F: the pinned files (`resolvePinnedFiles`), put back after every writer here. Absent without any. */
  pinnedFiles?: PinnedFileOutcome[];
}

export async function runPreflightPhase(params: {
  chatId: string;
  model: string;
  resolvedTier?: CanonicalModelId;
  originalPrompt?: string;
  buildIntent?: BuildIntent;
  buildSpec?: BuildSpec | null;
  resolvedScaffold: ScaffoldManifest | null;
  routePlan?: RoutePlan | null;
  orchestrationContract?: OrchestrationContract | null;
  previousFiles?: CodeFile[];
  formReplacement?: import("@/lib/gen/context/customer-form-replacement").CustomerFormReplacement;
  structuralEdits?: readonly import("@/lib/builder/customer-intent").CustomerStructuralEdit[];
  focusedIllustration?: import("@/lib/gen/context/focused-illustration").FocusedIllustration;
  /** Same resolved base as `previousFiles`. See `FinalizeParams.previousVersionId`. */
  previousVersionId?: string | null;
  /** Keys from that same base row. When set, skip any version re-read. */
  previousSelectedDossierEnvKeys?: string[];
  contentForVersion: string;
  /** Source emissions remain separate when semantic repairs return a complete project. */
  emittedFiles?: CodeFile[];
  onProgress?: FinalizeProgressCallback;
  /**
   * Dossiers vars verbatim-filer ska skyddas mot LLM-omskrivning i merge.
   * Trådas in från finalize-runner som härleder via orchestrationStreamMeta.
   * Om tom: verbatim-policy körs men hittar inga dossiers att skydda.
   */
  selectedDossiers?: DossierEntry[];
  /** Existing proven dossiers whose previous verbatim bytes stay frozen. */
  preservedDossiers?: DossierEntry[];
  /** Dossiers explicitly removed by this follow-up. */
  removedDossiers?: DossierEntry[];
  repairLedger?: RepairLedger;
  repairScopeId?: string;
  /**
   * Imported-repo decision already made for the verifier in this finalize
   * run. `null` means that lookup failed and preflight may retry once;
   * booleans are latched so verifier and persistence cannot disagree.
   */
  importedRepoModeHint?: boolean | null;
  /** FOTO: the campaign draft's photo files, added to a first build's merge (`mergeGeneratedProjectFiles`). */
  campaignDraftPhotos?: CodeFile[];
  /** L4 PR F: a first build's pinned files (the sketch's `lib/site-effects.ts`); a follow-up pins its base's. */
  pinnedFiles?: PinnedFile[];
}): Promise<PreflightPhaseResult> {
  const {
    chatId,
    model,
    resolvedTier,
    originalPrompt,
    buildIntent,
    buildSpec,
    resolvedScaffold,
    routePlan,
    orchestrationContract,
    previousFiles,
    structuralEdits,
    focusedIllustration,
    previousVersionId,
    previousSelectedDossierEnvKeys,
    onProgress,
    selectedDossiers,
    preservedDossiers,
    removedDossiers,
    repairLedger,
    repairScopeId,
    importedRepoModeHint,
    campaignDraftPhotos,
    pinnedFiles,
  } = params;
  const canonicalForm = params.formReplacement?.canonicalFile;
  let contentForVersion = canonicalForm
    ? serializeCodeProject([canonicalForm])
    : params.contentForVersion;
  let emittedFiles = (canonicalForm ? [canonicalForm] : params.emittedFiles)
    ?? parseCodeProject(contentForVersion).files;

  const parseMergePreflightStartedAt = Date.now();
  onProgress?.("parse_merge_preflight", { phase: "start" });
  // Before the partial-file repair: its autofix pass sees the merged project,
  // which for an imported repo includes the repo's own package.json.
  const importedRepoMode = await resolveImportedRepoMode({ chatId, previousFiles, importedRepoModeHint });

  const mergeParams = {
    chatId,
    resolvedScaffold,
    previousFiles,
    ...(structuralEdits?.length ? { structuralEdits } : {}),
    ...(focusedIllustration && { focusedIllustration }),
    selectedDossiers,
    preservedDossiers,
    removedDossiers,
    routePlan,
    ...(campaignDraftPhotos?.length && { campaignDraftPhotos }),
    ...(pinnedFiles?.length && { pinnedFiles }),
  };
  const inputCandidateForVerification = serializeProjectCandidateForVerifier(parseCodeProject(contentForVersion).files);
  let mergeResult = prepareGeneratedProjectCandidate({ ...mergeParams, contentForVersion, emittedFiles });
  // L4 PR F: restored once in any pass here stays restored.
  let pinnedOutcomes: PinnedFileOutcome[] | undefined = mergeResult.pinnedFiles;

  if (mergeResult.incompleteFiles?.length) {
    const issues = mergeResult.incompleteFiles.map(({ path, reason }) => `${path}: ${reason}`);
    const tentativeFiles = JSON.parse(mergeResult.filesJson) as CodeFile[];
    const repair = await tryRepairPartialFileOutput({
      contentForVersion: serializeProjectCandidateForVerifier(tentativeFiles),
      chatId,
      resolvedTier,
      partialFileIssues: issues,
      stage: buildSpec?.stage,
      builtSdkModules: collectBuiltTier3SdkModules(previousFiles ?? []),
      repairLedger,
      repairScopeId,
      ...(importedRepoMode ? { verbatimRepo: true } : {}),
    });
    // Binary files reach the repair model as a line each: an echo is no edit.
    const binaryPaths = nonTextFilePaths(tentativeFiles);
    const repairedFiles = parseCodeProject(repair.repairedContent ?? "").files.filter(
      (file) => !isEnvArtifactPath(file.path) && !binaryPaths.has(file.path),
    );
    const repairByPath = new Map(repairedFiles.map((file) => [file.path, file.content]));
    const previousByPath = new Map(previousFiles?.map((file) => [file.path, file.content]));
    if (mergeResult.incompleteFiles.some(({ path }) =>
      !repairByPath.has(path) || repairByPath.get(path) === previousByPath.get(path)
    )) {
      throw new PartialFileOutputError(chatId, resolvedScaffold?.id ?? null, issues);
    }

    emittedFiles = updateEmittedFilesAfterRepair(emittedFiles, tentativeFiles, repairedFiles, "llm");
    contentForVersion = serializeProjectCandidateForVerifier(emittedFiles);
    mergeResult = prepareGeneratedProjectCandidate({
      ...mergeParams,
      emittedFiles,
      contentForVersion: serializeCodeProject(mergeVersionFilesWithWarnings(tentativeFiles, repairedFiles).files),
    });
    pinnedOutcomes = mergePinnedOutcomes(pinnedOutcomes, mergeResult.pinnedFiles);
    if (mergeResult.incompleteFiles?.length) {
      throw new PartialFileOutputError(chatId, resolvedScaffold?.id ?? null,
        mergeResult.incompleteFiles.map(({ path, reason }) => `${path}: ${reason}`));
    }
  }

  let filesJson = mergeResult.filesJson;
  const generatedFiles = emittedFiles;
  let rejectedShrinks = mergeResult.rejectedShrinks;
  let rejectedStructural = mergeResult.rejectedStructural;
  let crossFileStubs = mergeResult.crossFileStubs;

  if (previousFiles && previousFiles.length > 0) {
    const previousContentLen = previousFiles.reduce((sum, f) => sum + (f.content?.length ?? 0), 0);
    const mergedContentLen = filesJson.length;
    const shrinkRatio = previousContentLen > 0 ? mergedContentLen / previousContentLen : 1;
    if (shrinkRatio < 0.25 && previousContentLen > 2000) {
      warnLog("engine", "Follow-up output is drastically smaller than previous version", {
        chatId,
        previousContentLen,
        mergedContentLen,
        shrinkRatio: Math.round(shrinkRatio * 100),
        generatedFileCount: generatedFiles.length,
        previousFileCount: previousFiles.length,
      });
      devLogAppend("in-progress", {
        type: "finalize.content-shrink-warning",
        chatId,
        previousContentLen,
        mergedContentLen,
        shrinkPercent: Math.round((1 - shrinkRatio) * 100),
        generatedFileCount: generatedFiles.length,
        previousFileCount: previousFiles.length,
      });
    }
  }

  const envLifecycleStage: "design" | "integrations" =
    buildSpec?.stage === "integrations" ? "integrations" : "design";
  // This scope owns both persisted env artifacts: the visible `env.example`
  // and the pipeline-authored `.env.local` needed by preflight verification.
  // Follow-up rounds often have an empty this-round dossier pick (visual
  // tweaks). Inherit from the chat snapshot, previous files, and the
  // previous version's selected_dossier_env_keys so the artifacts stay
  // byte-stable. Preview still rebuilds its runtime `.env.local` separately;
  // stored project values never enter files_json.
  let orchestrationSnapshot: unknown = null;
  let persistedEnvKeys: string[] | null = null;
  if (previousFiles && previousFiles.length > 0) {
    try {
      orchestrationSnapshot = await chatRepo.getChatOrchestrationSnapshot(chatId);
    } catch {
      orchestrationSnapshot = null;
    }
    persistedEnvKeys = await resolvePersistedEnvKeysFromPreviousBase({
      previousSelectedDossierEnvKeys,
      previousVersionId,
    });
  }
  const dossierEnvScope = resolveDossierEnvScopeForFinalize({
    selectedDossiers,
    removedDossiers,
    previousFiles,
    orchestrationSnapshot,
    persistedEnvKeys,
  });
  const projectEnvLocalOptions = {
    lifecycleStage: envLifecycleStage,
    selectedDossierEnvKeys: dossierEnvScope.envVars.map((envVar) => envVar.key),
  };

  const selectedDossierDependencies = !importedRepoMode && selectedDossiers?.length
    ? resolveCapabilityDependencies(
        selectedDossiers.map(({ capability }) => capability),
        selectedDossiers.map(({ id }) => id),
      )
    : undefined;

  let preflightResult = await runFinalizePreflight({
    chatId,
    model,
    resolvedTier,
    filesJson,
    buildSpec,
    routePlan,
    orchestrationContract,
    originalPrompt,
    repairLedger,
    repairScopeId,
    importedRepoMode,
    projectEnvLocalOptions,
    selectedDossierDependencies,
    // Lets the degeneracy cap protect base-identical inherited content from
    // being stubbed (prod chat 4d6b5546: imported template's 1.3 MB texture).
    previousFiles,
  });
  const preservedVerbatim = capturePreservedDossierVerbatimSnapshot({
    previousFiles: previousFiles ?? [],
    preservedDossiers: preservedDossiers ?? [],
  });
  assertPreservedDossierVerbatimFiles({
    files: JSON.parse(preflightResult.filesJson) as CodeFile[],
    snapshot: preservedVerbatim,
  });
  filesJson = preflightResult.filesJson;
  // OMTAG 1·05: scaffold-default blocking on LLM-only paths surfaces as a
  // hard preflight error so the version is marked verification-blocked
  // rather than silently serving a scaffold page.tsx under a user-specific
  // layout.tsx ("Nordic Future Summit" bug class).
  if (mergeResult.missingEmittedEssentials.length > 0) {
    const blockedIssues: FinalizePreflightIssue[] = mergeResult.missingEmittedEssentials.map(
      (path) => ({
        file: path,
        severity: "error" as const,
        message: `LLM did not emit ${path}; scaffold default was blocked to prevent brand leak (OMTAG 05).`,
        category: "code_structure_failure" as const,
      }),
    );
    preflightResult = {
      ...preflightResult,
      preflightIssues: [...preflightResult.preflightIssues, ...blockedIssues],
    };
  }
  filesJson = injectIntegrationManifestIntoFilesJson(filesJson, {
    lifecycleStage: envLifecycleStage,
  });

  // Cache appProjectId across both injection callsites (initial + post
  // partial-file-repair). Lookup is lazy because most generations don't
  // hit the repair branch.
  let cachedAppProjectId: string | null | undefined;
  const resolveAppProjectId = async (): Promise<string | null> => {
    if (cachedAppProjectId !== undefined) return cachedAppProjectId;
    try {
      const row = await chatRepo.getChat(chatId);
      const pid =
        typeof row?.project_id === "string" && row.project_id.trim()
          ? row.project_id.trim()
          : null;
      cachedAppProjectId = pid;
      return pid;
    } catch {
      cachedAppProjectId = null;
      return null;
    }
  };
  filesJson = await injectProjectEnvFileIntoFilesJson(filesJson, {
    appProjectId: await resolveAppProjectId(),
    lifecycleStage: envLifecycleStage,
    dossierEnvScope,
  });
  let finalizedFilesForPreview = preflightResult.finalizedFilesForPreview;
  let preflightFileCount = preflightResult.preflightFileCount;
  let preflightIssues = preflightResult.preflightIssues;
  let previewBlockingReason = preflightResult.previewBlockingReason;
  const threeDStubIssues = buildThreeDStubIssues(crossFileStubs);
  if (threeDStubIssues.length > 0) {
    preflightIssues = [...preflightIssues, ...threeDStubIssues];
    preflightResult = {
      ...preflightResult,
      preflightIssues,
    };
    previewBlockingReason =
      previewBlockingReason ??
      `Automatic preflight blocked preview: ${threeDStubIssues[0].file}: ${threeDStubIssues[0].message}`;
  }
  let partialFileIssues = preflightIssues
    .filter(isPartialFileOutputIssue)
    .map((issue) => `${issue.file}: ${issue.message}`);

  if (partialFileIssues.length > 0) {
    const originalPartialCount = partialFileIssues.length;
    devLogAppend("in-progress", {
      type: "partial-file-repair.attempting",
      chatId,
      issueCount: originalPartialCount,
      issues: partialFileIssues,
    });
    onProgress?.("parse_merge_preflight", {
      phase: "partial_file_repair",
      issueCount: originalPartialCount,
    });

    const partialRepair = await tryRepairPartialFileOutput({
      contentForVersion: serializeProjectCandidateForVerifier(JSON.parse(filesJson) as CodeFile[]),
      chatId,
      resolvedTier,
      partialFileIssues,
      stage: buildSpec?.stage,
      builtSdkModules: collectBuiltTier3SdkModules(previousFiles ?? []),
      repairLedger,
      repairScopeId,
      ...(importedRepoMode ? { verbatimRepo: true } : {}),
    });
    const repairedContent = partialRepair.repairedContent;

    if (repairedContent) {
      const currentFiles = JSON.parse(filesJson) as CodeFile[];
      // The model sees requirement keys, never persisted values. Its env echo
      // is not an edit; preserve those bytes while applying only code repairs.
      const binaryPaths = nonTextFilePaths(currentFiles);
      const repairedFiles = parseCodeProject(repairedContent).files
        .filter((file) => !isEnvArtifactPath(file.path) && !binaryPaths.has(file.path));
      emittedFiles = updateEmittedFilesAfterRepair(
        emittedFiles,
        currentFiles,
        repairedFiles,
        "llm",
      );
      contentForVersion = serializeProjectCandidateForVerifier(emittedFiles);
      const remergeResult = prepareGeneratedProjectCandidate({
        chatId,
        contentForVersion: serializeCodeProject(mergeVersionFilesWithWarnings(currentFiles, repairedFiles).files),
        emittedFiles,
        resolvedScaffold,
        previousFiles,
        selectedDossiers,
        preservedDossiers,
        removedDossiers,
        routePlan,
        ...(pinnedFiles?.length && { pinnedFiles }),
      });
      pinnedOutcomes = mergePinnedOutcomes(pinnedOutcomes, remergeResult.pinnedFiles);
      if (remergeResult.incompleteFiles?.length) {
        throw new PartialFileOutputError(chatId, resolvedScaffold?.id ?? null,
          remergeResult.incompleteFiles.map(({ path, reason }) => `${path}: ${reason}`));
      }
      // Parsing deliberately excludes dot-env paths. Keep the authoritative
      // pre-repair artifacts even on init without a previous version fallback.
      filesJson = JSON.stringify(mergeVersionFilesWithWarnings(
        JSON.parse(remergeResult.filesJson) as CodeFile[],
        currentFiles.filter((file) => isEnvArtifactPath(file.path)),
      ).files);
      // Concat shrink/structural rejections from the remerge so the SSE
      // payload reflects the full picture across both merge passes.
      rejectedShrinks = [...rejectedShrinks, ...remergeResult.rejectedShrinks];
      rejectedStructural = [...rejectedStructural, ...remergeResult.rejectedStructural];
      crossFileStubs = [...crossFileStubs, ...remergeResult.crossFileStubs];

      preflightResult = await runFinalizePreflight({
        chatId,
        model,
        resolvedTier,
        filesJson,
        buildSpec,
        routePlan,
        orchestrationContract,
        originalPrompt,
        repairLedger,
        repairScopeId,
        importedRepoMode,
        projectEnvLocalOptions,
        selectedDossierDependencies,
        previousFiles,
      });
      assertPreservedDossierVerbatimFiles({
        files: JSON.parse(preflightResult.filesJson) as CodeFile[],
        snapshot: preservedVerbatim,
      });
      filesJson = preflightResult.filesJson;
      // OMTAG 1·05: re-check LLM-only paths after the partial-file repair
      // remerge. If the repair LLM still didn't emit `app/page.tsx`, keep
      // the preflight error live.
      if (remergeResult.missingEmittedEssentials.length > 0) {
        const blockedIssues: FinalizePreflightIssue[] = remergeResult.missingEmittedEssentials.map(
          (path) => ({
            file: path,
            severity: "error" as const,
            message: `LLM did not emit ${path}; scaffold default was blocked to prevent brand leak (OMTAG 05).`,
            category: "code_structure_failure" as const,
          }),
        );
        preflightResult = {
          ...preflightResult,
          preflightIssues: [...preflightResult.preflightIssues, ...blockedIssues],
        };
      }
      filesJson = injectIntegrationManifestIntoFilesJson(filesJson, {
        lifecycleStage: envLifecycleStage,
      });
      filesJson = await injectProjectEnvFileIntoFilesJson(filesJson, {
        appProjectId: await resolveAppProjectId(),
        lifecycleStage: envLifecycleStage,
        dossierEnvScope,
      });
      finalizedFilesForPreview = preflightResult.finalizedFilesForPreview;
      preflightFileCount = preflightResult.preflightFileCount;
      preflightIssues = preflightResult.preflightIssues;
      previewBlockingReason = preflightResult.previewBlockingReason;
      const remergeThreeDStubIssues = buildThreeDStubIssues(crossFileStubs);
      if (remergeThreeDStubIssues.length > 0) {
        preflightIssues = [...preflightIssues, ...remergeThreeDStubIssues];
        preflightResult = {
          ...preflightResult,
          preflightIssues,
        };
        previewBlockingReason =
          previewBlockingReason ??
          `Automatic preflight blocked preview: ${remergeThreeDStubIssues[0].file}: ${remergeThreeDStubIssues[0].message}`;
      }
      partialFileIssues = preflightIssues
        .filter(isPartialFileOutputIssue)
        .map((issue) => `${issue.file}: ${issue.message}`);
    }

    if (partialFileIssues.length > 0) {
      devLogAppend("in-progress", {
        type: "project-sanity.error",
        chatId,
        message: repairedContent
          ? "Partial file repair attempted but issues persist."
          : "Generation produced partial file output before persist.",
        issues: partialFileIssues,
        repairAttempted: partialRepair.attempts > 0,
        repairAttempts: partialRepair.attempts,
      });
      throw new PartialFileOutputError(
        chatId,
        resolvedScaffold?.id ?? null,
        partialFileIssues,
      );
    }

    devLogAppend("in-progress", {
      type: "partial-file-repair.success",
      chatId,
      repairedFileCount: originalPartialCount,
      repairAttempts: partialRepair.attempts,
    });
  }

  let scaffoldRetry: ScaffoldRetrySuggestion | null = null;
  if (resolvedScaffold && originalPrompt && buildIntent) {
    scaffoldRetry = await inferScaffoldRetrySuggestion({
      prompt: originalPrompt,
      buildIntent,
      resolvedScaffold,
      preflightIssues,
      previewBlockingReason,
      finalizedFilesForPreview,
    });
    if (scaffoldRetry) {
      devLogAppend("in-progress", {
        type: "scaffold-retry.suggested",
        chatId,
        currentScaffoldId: scaffoldRetry.currentScaffoldId,
        suggestedScaffoldId: scaffoldRetry.suggestedScaffoldId,
        failureType: scaffoldRetry.failureType,
        source: scaffoldRetry.source,
        confidence: scaffoldRetry.confidence,
      });
    }
  }

  assertPreservedDossierVerbatimFiles({
    files: JSON.parse(filesJson) as CodeFile[],
    snapshot: preservedVerbatim,
  });

  // L4 PR F: the post-merge fixers and the partial-file repair write after the
  // merge, so the pinned files go back as given once more, in the persisted
  // files and in the preview's.
  const pins = resolvePinnedFiles({ previousFiles, pinnedFiles });
  if (pins.length) {
    const persisted = enforcePinnedFiles(JSON.parse(filesJson) as CodeFile[], pins);
    if (persisted.outcomes.some(({ restored }) => restored)) {
      filesJson = JSON.stringify(persisted.files);
      devLogAppend("in-progress", { type: "pinned-file-restored", chatId, after: "preflight",
        paths: persisted.outcomes.filter(({ restored }) => restored).map(({ path }) => path) });
    }
    if (finalizedFilesForPreview.length) finalizedFilesForPreview = enforcePinnedFiles(finalizedFilesForPreview, pins).files;
    pinnedOutcomes = mergePinnedOutcomes(pinnedOutcomes, persisted.outcomes);
  }

  const stepTelemetry = createFinalizeStepTelemetry(
    parseMergePreflightStartedAt,
    "done",
    {
      fileCount: preflightFileCount,
      issueCount: preflightIssues.length,
      previewBlocked: !preflightResult.previewStart.canStartPreview,
      scaffoldRetrySuggested: scaffoldRetry?.suggestedScaffoldId ?? null,
    },
  );

  return {
    contentForVersion,
    emittedFiles,
    importedRepoMode,
    candidateChangedByPreflight: inputCandidateForVerification !== serializeProjectCandidateForVerifier(JSON.parse(filesJson) as CodeFile[]),
    filesJson,
    preflightResult,
    preflightIssues,
    preflightFileCount,
    previewBlockingReason,
    finalizedFilesForPreview,
    scaffoldRetry,
    rejectedShrinks,
    rejectedStructural,
    selectedDossierEnvKeys: dossierEnvScope.envVars.map((envVar) => envVar.key),
    crossFileStubs,
    stepTelemetry,
    ...(pinnedOutcomes?.length && { pinnedFiles: pinnedOutcomes }),
  };
}

async function resolvePersistedEnvKeysFromPreviousBase(params: {
  previousSelectedDossierEnvKeys?: string[];
  previousVersionId?: string | null;
}): Promise<string[] | null> {
  if (params.previousSelectedDossierEnvKeys !== undefined) {
    return params.previousSelectedDossierEnvKeys.filter(
      (key): key is string => typeof key === "string" && key.length > 0,
    );
  }
  if (!params.previousVersionId) return null;
  try {
    const previousVersion = await chatRepo.getVersionById(params.previousVersionId);
    return Array.isArray(previousVersion?.selected_dossier_env_keys)
      ? previousVersion.selected_dossier_env_keys.filter(
          (key): key is string => typeof key === "string" && key.length > 0,
        )
      : null;
  } catch {
    return null;
  }
}
