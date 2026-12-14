/**
 * `runFinalizeFastPath` — the post-autofix deep pipeline executed by
 * `finalizeAndSaveVersion` after URL expansion + mechanical autofix.
 *
 * Phases:
 *   1. validate syntax (+ optional warm typecheck)
 *   2. materialize images (deep path only)
 *   3. parse + merge + preflight (+ scaffold-default block check,
 *      integration manifest inject, project env inject, partial-file
 *      repair with retry)
 *   4. verifier pass on the complete candidate; reprepare repairs before confirmation
 *   5. scaffold-retry suggestion
 *
 * Split out of `finalize-version.ts` (OMTAG-03 wave-rest) — no behavior
 * change. Internally delegates verifier/preflight sub-logic to
 * `./verifier-phase.ts` and `./preflight-phase.ts` to keep each file
 * under the 400-line ceiling.
 */

import type { BuildIntent } from "@/lib/builder/build-intent";
import type { BuildSpec } from "@/lib/gen/build-spec";
import type { OpeningAiImage } from "@/lib/gen/post-process/ai-opening-image";
import type { OrchestrationContract } from "@/lib/gen/orchestration-contract";
import type { ScaffoldManifest } from "@/lib/gen/scaffolds";
import { parseCodeProject, serializeCodeProject, type CodeFile } from "@/lib/gen/parser";
import { isEnvArtifactPath } from "@/lib/integrations/stub-env-filter";
import { collectBuiltTier3SdkModules } from "@/lib/integrations/tier3-sdk-deny";
import { mergeVersionFilesWithWarnings } from "@/lib/gen/version-file-merge";
import {
  mergePinnedOutcomes,
  nonTextFilePaths,
  serializeProjectCandidateForVerifier,
  updateEmittedFilesAfterRepair,
  type PinnedFile,
  type PinnedFileOutcome,
} from "../finalize-merge";
import type { CanonicalModelId } from "@/lib/models/catalog";
import type { RoutePlan } from "@/lib/gen/route-plan";
import type { DossierEntry } from "@/lib/gen/dossiers/types";
import type { BusinessFactsPersisted } from "@/lib/projects/business-facts-schema";
import { runAutoFix } from "@/lib/gen/autofix/pipeline";
import { customerContactRegressed, requiredContactLiterals } from "@/lib/gen/verify/customer-render-evidence";
import { customerFormReplacementDrift } from "@/lib/gen/context/customer-form-replacement";
import { RepairLedger } from "@/lib/gen/autofix/llm-repair-gate";
import { validateAndFix } from "@/lib/gen/autofix/validate-and-fix";
import { preserveCopyEditPhotos } from "@/lib/gen/post-process/stock-photo-sources";
import { applyMaterializedPhotoCredits, runDeepImageMaterialization, type MaterializedPhotoCredits } from "./image-phase";
import * as chatRepo from "@/lib/db/chat-repository-pg";
import { devLogAppend } from "@/lib/logging/dev-log";
import { applyKnownImageReplacementsToContent, type KnownImageReplacementMap } from "@/lib/utils/image-validator";
import { createFinalizeStepTelemetry } from "./step-telemetry";
import {
  ensureNonEmptyGenerationContent,
  resolveImageMaterializationLimit,
  resolveVerifierPassPolicy,
} from "./policy";
import { runVerifierPhase } from "./verifier-phase";
import { runPreflightPhase } from "./preflight-phase";
import type {
  FinalizeFastPathResult,
  FinalizePathPolicy,
  FinalizeProgressCallback,
  FinalizeStepTelemetryMap,
} from "./types";
import type { AutofixRiskSummary } from "./pre-phases";

const EMPTY_AUTOFIX_RISK: AutofixRiskSummary = {
  safeFixCount: 0,
  riskyFixCount: 0,
  riskyFixerIds: [],
};

function buildSpecOrCapabilitiesIndicate3D(params: {
  buildSpec?: BuildSpec | null;
  requestedCapabilities?: string[];
}): boolean {
  const buildSpecSignals = params.buildSpec?.capabilityFlags?.signals ?? [];
  if (buildSpecSignals.includes("needs3D") || buildSpecSignals.includes("needsPhysics")) {
    return true;
  }
  return (params.requestedCapabilities ?? []).some((capability) => {
    const normalized = capability.trim().toLowerCase();
    return (
      normalized === "visual-3d" ||
      normalized === "physics-3d" ||
      normalized === "needs3d" ||
      normalized === "needsphysics"
    );
  });
}

/**
 * Mirror of `isFeatureFlagEnabled` in
 * `src/lib/gen/preview/warm-typecheck.ts`. When `SAJTMASKIN_PRE_VM_TYPECHECK`
 * is truthy the operator wants pre-VM typecheck regardless of any
 * quality-gate-planning skip — preventing the white-preview bug where a
 * later QG lane was supposed to catch missing-imports/typecheck failures
 * but the build was already shipped to the user.
 *
 * Kept local (rather than imported) so this guard is self-contained and
 * does not pull `node:os`/`node:fs` into modules that don't already use
 * them; the truthy normalization is intentionally identical.
 */
function isPreVmTypecheckForcedByEnv(): boolean {
  const raw = process.env.SAJTMASKIN_PRE_VM_TYPECHECK?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

export async function runFinalizeFastPath(params: {
  chatId: string;
  /** The customer's «AI-bilder» switch (etapp B1). Absent means off. */
  imageGenerations?: boolean;
  /** BILD 2 B: the build's image creator with its prefetched opening image. */
  openingAiImage?: OpeningAiImage;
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
  previousVersionId?: string | null;
  previousSelectedDossierEnvKeys?: string[];
  onProgress?: FinalizeProgressCallback;
  contentForVersion: string;
  finalizePath: FinalizePathPolicy;
  repairPassIndex: number;
  /**
   * True when the caller already ran a deterministic autofix pass on
   * `contentForVersion`. Forwarded to `validateAndFix` to skip its
   * redundant initial mechanical pass.
   */
  alreadyMechanicallyFixed: boolean;
  /**
   * Risk summary for the deterministic autofix pass that already ran before
   * this phase. Safe-only runs may skip the read-only verifier; risky fixers
   * keep verifier coverage when the base policy says it should run.
   */
  autoFixRisk?: AutofixRiskSummary;
  /**
   * Canonical or legacy capability ids from orchestration stream metadata.
   * Used only to prevent the safe-only skip from disabling verifier coverage
   * for 3D/canvas flows.
   */
  requestedCapabilities?: string[];
  /**
   * True when a later quality-gate lane (client and/or async) is expected
   * to run for this generation. Heuristik — ensam INTE tillräcklig för
   * warm-tsc-skip (se `qualityGatePlanned` nedan).
   */
  willRunQualityGate: boolean;
  /**
   * Whether the downstream quality gate includes `typecheck`.
   */
  qualityGateChecksIncludesTypecheck: boolean;
  /**
   * Stark signal från callsiten att quality-gate faktiskt är **planerad**
   * (inte bara heuristiskt förväntad). Wave 7 R2 guard — utan explicit
   * `qualityGatePlanned === true` kör vi ALLTID warm-tsc i finalize.
   *
   * Motiv: `willRunQualityGate` sattes tidigare lite optimistiskt som
   * `true` per default i builder-streamen. Om quality-gate senare
   * hoppades över (t.ex. via `design_preview_skip_verify`-policy på
   * F2-init) hade vi varken warm-tsc- ELLER QG-resultat = tyst lucka.
   * Med denna guard krävs två signaler samtidigt för att skippa:
   *   (1) `qualityGatePlanned === true` (callsite vet att QG kommer köra)
   *   (2) `qualityGateChecksIncludesTypecheck === true` (QG täcker tsc)
   */
  qualityGatePlanned?: boolean;
  /**
   * Dossiers vars verbatim-filer ska skyddas vid merge. Trådas vidare
   * till `runPreflightPhase`. Default tom array (verbatim-policy körs men
   * hittar inga skyddade filer).
   */
  selectedDossiers?: DossierEntry[];
  /** Existing proven dossiers whose previous verbatim bytes are request-locally frozen. */
  preservedDossiers?: DossierEntry[];
  /** Dossiers explicitly removed by this follow-up; their owned files are deleted after merge. */
  removedDossiers?: DossierEntry[];
  /** Stable id for repair-ledger dedupe within this finalize run. */
  repairScopeId: string;
  /**
   * Imported-repo decision the runner already made for this finalize run.
   * Omitted → preflight looks it up; validateAndFix then runs without it.
   */
  importedRepoModeHint?: boolean;
  /**
   * H15: Företagsuppgifter the customer entered in the wizard or the portal,
   * as codegen got them. Never written into the order, so the first build's
   * contact scan reads their phone and e-mail as a confirmed source.
   */
  businessFacts?: BusinessFactsPersisted | null;
  /**
   * FOTO: the campaign's first build (`runner.ts` passes it only without a
   * base). The draft's opening leads, so the image phase orders no AI image.
   */
  campaignFirstBuild?: boolean;
  /**
   * FOTO: the campaign draft's photo files, made on the server from the
   * stored draft. The version carries them; models see their paths only.
   */
  campaignDraftPhotos?: CodeFile[];
  /**
   * L4 PR F: the sketch build's pinned files (`lib/site-effects.ts`), first
   * build only (`runner.ts`); a follow-up pins its base's own (`resolvePinnedFiles`).
   */
  pinnedFiles?: PinnedFile[];
}): Promise<FinalizeFastPathResult & {
  /** L4 PR F: what the version carries of the pinned files, for the receipt (PR G). Absent without any. */
  pinnedFiles?: PinnedFileOutcome[];
}> {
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
    formReplacement,
    structuralEdits,
    focusedIllustration,
    previousVersionId,
    previousSelectedDossierEnvKeys,
    onProgress,
    finalizePath,
    repairPassIndex,
    alreadyMechanicallyFixed,
    autoFixRisk = EMPTY_AUTOFIX_RISK,
    requestedCapabilities,
    willRunQualityGate,
    qualityGateChecksIncludesTypecheck,
    qualityGatePlanned,
    selectedDossiers,
    preservedDossiers,
    removedDossiers,
    repairScopeId,
    importedRepoModeHint,
    businessFacts,
    campaignDraftPhotos,
    pinnedFiles,
  } = params;
  // A first build only: with a base, the photos are already the base's files.
  const draftPhotos = previousFiles?.length ? [] : campaignDraftPhotos ?? [];
  const firstBuildPins = previousFiles?.length ? [] : pinnedFiles ?? [];
  let contentForVersion = params.contentForVersion;
  const stepTelemetry: FinalizeStepTelemetryMap = {};
  const repairLedger = new RepairLedger();
  // Wave 7 R2 guard: warm-tsc skippas BARA när callsiten explicit flaggar
  // att quality-gate är planerad OCH kommer köra typecheck. Utan båda
  // signalerna: kör warm-tsc ändå (säker fallback).
  //
  // SAJ-61 P0/c3: When `SAJTMASKIN_PRE_VM_TYPECHECK` is truthy the env
  // is the operator's explicit "always typecheck before VM" signal. It
  // must override the QG-planned skip so an F2 build with broken types
  // never reaches the preview as a white page. Mirrors the truthy-value
  // normalization in `src/lib/gen/preview/warm-typecheck.ts`.
  //
  // Detta ersätter tidigare heuristik (`willRunQualityGate` ensam), som
  // kunde lämna oss utan varken warm-tsc eller QG-resultat om quality-gate
  // senare hoppades över (t.ex. via `design_preview_skip_verify`-policy på
  // F2-init med 0 preflight-fel).
  //
  // Telemetri: `warmTscSkipped` i `site.done` exponeras via backoffice
  // `llm_flode_telemetry.py` så vi kan mäta skip-rate över tid.
  const envForcesPreVmTypecheck = isPreVmTypecheckForcedByEnv();
  const skipWarmTsc =
    !envForcesPreVmTypecheck &&
    qualityGatePlanned === true &&
    willRunQualityGate &&
    qualityGateChecksIncludesTypecheck;

  ensureNonEmptyGenerationContent({
    contentForVersion,
    chatId,
    resolvedScaffold,
    previousFiles,
    stage: "before_validation",
  });
  // A Design follow-up on an integration version keeps the SDK imports the
  // base version already built (Design SDK guard exemption).
  const builtSdkModules = collectBuiltTier3SdkModules(previousFiles ?? []);

  // ── Phase 1: validate syntax ────────────────────────────────────────────
  const validateStartedAt = Date.now();
  onProgress?.("validate_syntax", { phase: "start" });
  const syntaxResult = await validateAndFix(contentForVersion, {
    chatId,
    model,
    resolvedTier,
    stage: buildSpec?.stage,
    builtSdkModules,
    ...(importedRepoModeHint ? { verbatimRepo: true } : {}),
    alreadyMechanicallyFixed,
    // Wave 3 consolidation: the warm-tsc pass now lives inside
    // `validateAndFix` and runs after esbuild reaches `passed`. F3 keeps
    // forcing it on so the integrations build always pays for the check.
    resolvedScaffold,
    forceTsc: !skipWarmTsc && buildSpec?.stage === "integrations",
    skipWarmTsc,
    repairLedger,
    repairScopeId,
    onProgress: (evt) => {
      onProgress?.("validate_syntax", {
        pass: evt.pass,
        phase: evt.phase,
        errorCount: evt.errorCount,
      });
    },
  });
  contentForVersion = syntaxResult.content;
  onProgress?.("validate_syntax", {
    phase: "done",
    durationMs: Date.now() - validateStartedAt,
    fixerUsed: syntaxResult.fixerUsed,
    errorsBefore: syntaxResult.errorsBefore,
    errorsAfter: syntaxResult.errorsAfter,
    result: syntaxResult.status,
    tsc: syntaxResult.tsc ?? null,
  });
  stepTelemetry.validate_syntax = createFinalizeStepTelemetry(validateStartedAt, "done", {
    fixerUsed: syntaxResult.fixerUsed,
    fixerImproved: syntaxResult.fixerImproved,
    errorsBefore: syntaxResult.errorsBefore,
    errorsAfter: syntaxResult.errorsAfter,
    earlyStopReason: syntaxResult.earlyStopReason,
    result: syntaxResult.status,
    tsc: syntaxResult.tsc ?? null,
  });

  if (syntaxResult.fixerUsed || syntaxResult.status !== "passed") {
    devLogAppend("in-progress", {
      type: "syntax-validation.result",
      chatId,
      fixerImproved: syntaxResult.fixerImproved,
      errorsBefore: syntaxResult.errorsBefore,
      errorsAfter: syntaxResult.errorsAfter,
      status: syntaxResult.status,
      pipelineError: syntaxResult.pipelineError,
      scaffoldId: params.resolvedScaffold?.id ?? null,
      resolvedTier: params.resolvedTier ?? null,
    });
  }

  ensureNonEmptyGenerationContent({
    contentForVersion,
    chatId,
    resolvedScaffold,
    previousFiles,
    stage: "after_validation",
  });

  const isCopyFollowUp = buildSpec?.generationMode === "followUp" && buildSpec.changeScope === "copy";
  if (isCopyFollowUp) {
    contentForVersion = preserveCopyEditPhotos(contentForVersion, previousFiles ?? [], originalPrompt);
  }

  let knownImageReplacements: KnownImageReplacementMap = {};
  try {
    knownImageReplacements = await chatRepo.getKnownBrokenImageReplacements(chatId);
    const knownImageHeal = applyKnownImageReplacementsToContent(
      contentForVersion,
      knownImageReplacements,
    );
    if (knownImageHeal.replacedCount > 0) {
      contentForVersion = knownImageHeal.content;
      devLogAppend("in-progress", {
        type: "image-replacement.finalize",
        chatId,
        source: "known-broken-image-map",
        replacedCount: knownImageHeal.replacedCount,
      });
    }
  } catch (error) {
    console.warn("[image-validator] Failed to apply known image replacements:", error);
  }

  // ── Phase 2: materialize images (deep path only) ────────────────────────
  let photoCredits: MaterializedPhotoCredits | undefined;
  if (finalizePath.runDeepPath) {
    const imageStartedAt = Date.now();
    const maxReplacements = resolveImageMaterializationLimit(buildSpec);
    onProgress?.("materialize_images", { phase: "start" });
    try {
      const imgResult = await runDeepImageMaterialization({
        content: contentForVersion, previousFiles, buildSpec, originalPrompt, maxReplacements,
        chatId, imageGenerations: params.imageGenerations === true,
        ...(params.openingAiImage && { openingAiImage: params.openingAiImage }),
        ...(params.campaignFirstBuild && !previousFiles?.length && { campaignDraftOpening: true }),
      });
      const imageCounts = {
        replacedCount: imgResult.replacedCount,
        searchHitCount: imgResult.searchHitCount,
        fallbackCount: imgResult.fallbackCount,
        skippedCount: imgResult.skippedCount,
      };
      if (imgResult.replacedCount > 0) {
        contentForVersion = imgResult.content;
        const { credits, galleryCredits, galleryFallbacks } = imgResult;
        photoCredits = { credits, galleryCredits, galleryFallbacks };
        devLogAppend("in-progress", {
          type: "image-materialization",
          chatId,
          ...imageCounts,
          queries: imgResult.queries.slice(0, 10),
        });
      }
      onProgress?.("materialize_images", {
        phase: "done",
        durationMs: Date.now() - imageStartedAt,
        ...imageCounts,
      });
      stepTelemetry.materialize_images = createFinalizeStepTelemetry(imageStartedAt, "done", {
        maxReplacements,
        ...imageCounts,
      });
    } catch (imgErr) {
      console.warn("[image-materializer] Non-fatal error, continuing with placeholders:", imgErr);
      onProgress?.("materialize_images", { phase: "error" });
      stepTelemetry.materialize_images = createFinalizeStepTelemetry(imageStartedAt, "error");
    }
  } else {
    onProgress?.("materialize_images", { phase: "skipped", reason: finalizePath.reason });
    stepTelemetry.materialize_images = createFinalizeStepTelemetry(Date.now(), "skipped", {
      reason: finalizePath.reason,
    });
  }
  contentForVersion = applyMaterializedPhotoCredits(contentForVersion, photoCredits);

  // ── Phase 3: verifier pass (+ optional LLM-fixer rerun) ─────────────────
  const verifierTier = resolvedTier ?? "pro";
  const protectedContacts = requiredContactLiterals(originalPrompt ?? "");
  const verifierPolicy = resolveVerifierPassPolicy({
    buildSpec,
    finalizePath,
    repairPassIndex,
  });
  const has3DSignal = buildSpecOrCapabilitiesIndicate3D({
    buildSpec,
    requestedCapabilities,
  });
  const hasSafeOnlyFixes =
    autoFixRisk.safeFixCount > 0 && autoFixRisk.riskyFixCount === 0;
  const hasRiskyFixes = autoFixRisk.riskyFixCount > 0;
  // Efterputs (coach-lucka 1): `autoFixRisk` only covers the PRE-phase
  // autofix. `validateAndFix` runs AFTER that summary and can rewrite content
  // via LLM fixers (esbuild syntax fix or warm-tsc RepairGate). An
  // LLM rewrite is risky by definition (see fixer-registry `llm-*` entries),
  // so it must block the safe-only verifier skip. Deliberately NOT blocked:
  // `tsc.repaired` from the deterministic import repair alone — those fixes
  // are mechanical, safe-classed and already carry a warm-tsc receipt.
  const hasLlmFixesInValidate =
    syntaxResult.fixerUsed === true || syntaxResult.llmFixCount > 0;
  // Complete preparation, including partial-file repair and env scope, owns
  // the persisted candidate BEFORE semantic verification.
  const preflightParams = {
    chatId, model, resolvedTier, originalPrompt, buildIntent, buildSpec,
    resolvedScaffold, routePlan, orchestrationContract, previousFiles,
    ...(formReplacement ? { formReplacement } : {}),
    ...(structuralEdits?.length ? { structuralEdits } : {}),
    ...(focusedIllustration && { focusedIllustration }),
    previousVersionId, previousSelectedDossierEnvKeys, onProgress,
    selectedDossiers, preservedDossiers, removedDossiers, repairLedger, repairScopeId,
    ...(importedRepoModeHint !== undefined ? { importedRepoModeHint } : {}),
    ...(draftPhotos.length > 0 && { campaignDraftPhotos: draftPhotos }),
    ...(firstBuildPins.length > 0 && { pinnedFiles: firstBuildPins }),
  };
  let preflightOutcome = await runPreflightPhase({ ...preflightParams, contentForVersion });
  let generationContentForVersion = preflightOutcome.contentForVersion;
  const verifierSkippedBySafeFixesOnly =
    verifierPolicy.run && finalizePath.reason !== "high_quality_profile" &&
    !protectedContacts.length &&
    hasSafeOnlyFixes && !has3DSignal && !hasLlmFixesInValidate && !preflightOutcome.candidateChangedByPreflight;
  const verifierReason = verifierSkippedBySafeFixesOnly
    ? "safe_fixes_only"
    : verifierPolicy.run && hasRiskyFixes
      ? "risky_fixes"
      : verifierPolicy.run && hasSafeOnlyFixes && hasLlmFixesInValidate
        ? "llm_fixes_in_validate"
        : verifierPolicy.reason;
  if (verifierSkippedBySafeFixesOnly) {
    devLogAppend("in-progress", {
      type: "verifier.skipped",
      chatId,
      reason: "safe_fixes_only",
      repairPassIndex,
      ...autoFixRisk,
    });
  }

  const verifierOutcome = await runVerifierPhase({
    enabled: verifierPolicy.run && !verifierSkippedBySafeFixesOnly,
    reason: verifierReason,
    chatId, model, resolvedTier, verifierTier, buildSpec, resolvedScaffold,
    protectedContacts,
    // H09: only the customer's own wording confirms a contact detail, and
    // `originalPrompt` is this turn's message. Earlier customer messages are
    // not loaded here, so the scan runs on the first build only: in a
    // follow-up it would report the customer's own details from an earlier turn.
    // H15: the phone and e-mail the customer entered as Företagsuppgifter are
    // the customer's own wording too, even though they are not in the order.
    ...(buildSpec?.generationMode === "init"
      ? {
          confirmedContactSources: [
            originalPrompt ?? "",
            ...[businessFacts?.contact.phone, businessFacts?.contact.email]
              .filter((value): value is string => Boolean(value)),
          ],
        }
      : {}),
    repairPassIndex, onProgress, repairLedger, repairScopeId,
    contentForVersion: serializeProjectCandidateForVerifier(JSON.parse(preflightOutcome.filesJson) as CodeFile[]),
    // The verifier judges the whole prepared project. For an imported repo that
    // includes the repo's own package.json, which must stay verbatim.
    runAutoFix: (content) =>
      runAutoFix(content, {
        chatId, model, stage: buildSpec?.stage, builtSdkModules,
        ...(preflightOutcome.importedRepoMode ? { verbatimRepo: true } : {}),
      }),
    prepareCandidate: async (repairedContent, source) => {
      const currentFiles = JSON.parse(preflightOutcome.filesJson) as CodeFile[];
      // The model sees env keys only. Never replace persisted env bytes with
      // that redacted view, or accept model-written values as configured secrets.
      // Copy repair starts from the photo already selected and credited in the
      // prepared candidate, including a source that changed during this turn.
      const repairWithSavedPhotos = isCopyFollowUp
        ? preserveCopyEditPhotos(repairedContent, currentFiles)
        : repairedContent;
      const healedRepair = applyKnownImageReplacementsToContent(repairWithSavedPhotos, knownImageReplacements);
      const credited = applyMaterializedPhotoCredits(healedRepair.content, photoCredits);
      // Binary files reach the model as a line each: an echo is no edit.
      const binaryPaths = nonTextFilePaths(currentFiles);
      const repairedFiles = parseCodeProject(credited).files
        .filter((file) => !isEnvArtifactPath(file.path) && !binaryPaths.has(file.path));
      const emittedFiles = updateEmittedFilesAfterRepair(
        preflightOutcome.emittedFiles, currentFiles, repairedFiles, source,
      );
      const candidateFiles = mergeVersionFilesWithWarnings(currentFiles, repairedFiles).files;
      const prepared = await runPreflightPhase({
        ...preflightParams,
        contentForVersion: serializeCodeProject(candidateFiles),
        emittedFiles,
        importedRepoModeHint: preflightOutcome.importedRepoMode,
      });
      const preparedFiles = JSON.parse(prepared.filesJson) as CodeFile[];
      const content = serializeProjectCandidateForVerifier(preparedFiles);
      return {
        content,
        preflightRegressed: Boolean(prepared.previewBlockingReason && prepared.previewBlockingReason !== preflightOutcome.previewBlockingReason) ||
          Boolean(formReplacement && previousFiles &&
            customerFormReplacementDrift(formReplacement, previousFiles, preparedFiles).length) ||
          customerContactRegressed(originalPrompt ?? "", currentFiles, preparedFiles),
        accept() {
          // A repair of another file does not undo a change the first merge rejected.
          const before = new Map(currentFiles.map((file) => [file.path, file.content]));
          const after = new Map(preparedFiles.map((file) => [file.path, file.content]));
          function retained<T extends { file: string }>(previous: T[], next: T[]): T[] {
            const reported = new Set(next.map((issue) => issue.file));
            const unchanged = previous.filter(({ file }) =>
              !reported.has(file) && after.has(file) && after.get(file) === before.get(file),
            );
            return [...unchanged, ...next];
          }
          // L4 PR F: a pinned file the first pass put back stays reported as restored.
          const pinned = mergePinnedOutcomes(preflightOutcome.pinnedFiles, prepared.pinnedFiles);
          preflightOutcome = {
            ...prepared,
            rejectedShrinks: retained(preflightOutcome.rejectedShrinks, prepared.rejectedShrinks),
            rejectedStructural: retained(preflightOutcome.rejectedStructural, prepared.rejectedStructural),
            ...(pinned.length && { pinnedFiles: pinned }),
          };
          generationContentForVersion = serializeProjectCandidateForVerifier(prepared.emittedFiles);
          return content;
        },
      };
    },
  });
  stepTelemetry.verifier = verifierOutcome.stepTelemetry;
  const verifierBlockingFindings = verifierOutcome.verifierBlockingFindings;

  return {
    contentForVersion: generationContentForVersion,
    syntaxResult,
    filesJson: preflightOutcome.filesJson,
    preflightResult: preflightOutcome.preflightResult,
    preflightIssues: preflightOutcome.preflightIssues,
    preflightFileCount: preflightOutcome.preflightFileCount,
    previewBlockingReason: preflightOutcome.previewBlockingReason,
    finalizedFilesForPreview: preflightOutcome.finalizedFilesForPreview,
    scaffoldRetry: preflightOutcome.scaffoldRetry,
    verifierBlockingFindings,
    rejectedShrinks: preflightOutcome.rejectedShrinks,
    rejectedStructural: preflightOutcome.rejectedStructural,
    selectedDossierEnvKeys: preflightOutcome.selectedDossierEnvKeys,
    crossFileStubs: preflightOutcome.crossFileStubs,
    // Fas 3 (RepairGate): hand the run's ledger out so post-finalize repair
    // lanes (server-verify / build-error repair) dedupe against LLM repairs
    // already attempted in finalize.
    repairLedger,
    stepTelemetry: {
      ...stepTelemetry,
      parse_merge_preflight: preflightOutcome.stepTelemetry,
    },
    ...(preflightOutcome.pinnedFiles?.length && { pinnedFiles: preflightOutcome.pinnedFiles }),
  };
}
