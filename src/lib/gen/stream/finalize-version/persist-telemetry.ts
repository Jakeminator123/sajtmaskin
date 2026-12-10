/**
 * Telemetry record persistence — best-effort wrapper around
 * `createGenerationTelemetryRecord` with the full input set that the
 * finalize pipeline assembles.
 *
 * Split out of `finalize-version.ts` (OMTAG-03 wave-rest) — no behavior
 * change.
 */

import type { BuildIntent } from "@/lib/builder/build-intent";
import type { BuildSpec } from "@/lib/gen/build-spec";
import type { ScaffoldManifest } from "@/lib/gen/scaffolds";
import type { ScaffoldRetrySuggestion } from "@/lib/gen/scaffolds/scaffold-aware-retry";
import { createGenerationTelemetryRecord } from "@/lib/db/services/generation-telemetry";
import { isCanonicalModelId, type CanonicalModelId } from "@/lib/models/catalog";
import { getPhaseRoutingSummary } from "@/lib/models/phase-routing";
import { readRecipeSourceReceipt } from "@/lib/gen/orchestrate/source-receipt";
import type {
  FinalizeStepTelemetryMap,
  FinalizeSyntaxResult,
} from "./types";
import type { AutofixFixerSummary, AutofixRiskSummary } from "./pre-phases";
import {
  BUTTON_TEXT_MIN_CONTRAST,
  type ButtonContrastFinding,
} from "@/lib/gen/autofix/rules/button-contrast-check";

const SHORT_COMMIT = /^[0-9a-f]{7,40}$/i;

/**
 * Which deployment and code built the version (`meta.deployment`, read by
 * `/admin/grundval`). Staging and local builds share the DEV database, so
 * without it they cannot be told apart. Only the environment name and the
 * commit: `production` and `preview` as Vercel names them, everything else
 * (no Vercel, `vercel dev`, a pulled `.env.local`) is `local`. The commit is
 * Vercel's own SHA, shortened, and left out when there is none.
 */
export function readDeploymentStamp(
  env: Record<string, string | undefined> = process.env,
): { env: "production" | "preview" | "local"; commit?: string } {
  const vercelEnv = env.VERCEL_ENV?.trim().toLowerCase();
  const name = vercelEnv === "production" || vercelEnv === "preview" ? vercelEnv : "local";
  const sha = env.VERCEL_GIT_COMMIT_SHA?.trim() ?? "";
  return SHORT_COMMIT.test(sha) ? { env: name, commit: sha.slice(0, 9).toLowerCase() } : { env: name };
}

export async function persistTelemetryRecord(params: {
  chatId: string;
  versionId: string;
  assessedFilesJson?: string;
  resolvedScaffold: ScaffoldManifest | null;
  scaffoldSelection: Record<string, unknown> | null;
  model: string;
  buildIntent: BuildIntent | undefined;
  repairPassIndex: number;
  runAutofix: boolean;
  syntaxResult: FinalizeSyntaxResult;
  preflightErrors: Array<{ message: string }>;
  preflightWarnings: Array<{ message: string }>;
  hasPreviewBlockingPreflightErrors: boolean;
  hasVerificationBlockingErrors: boolean;
  /**
   * SAJ-59: explicit signal for "preflight had verification-blocking errors"
   * — used to populate `qualityGateResult` with `preflight_failed` vs
   * `verifier_failed` distinct values. Without it we can't tell whether
   * `hasVerificationBlockingErrors` came from preflight or verifier-only.
   * Defaults to `hasVerificationBlockingErrors && !verifierBlocked` if the
   * caller doesn't pass it (back-compat).
   */
  hasPreflightVerificationErrors?: boolean;
  previewBlockingReason: string | null;
  startedAt: number;
  /**
   * Wall-clock ms from engine stream wrapper start (`startedAt` =
   * `engineStartedAt` in generation-stream) until finalize begins.
   * Measured at the stream→finalize boundary in runner.ts
   * (`finalizePipelineStartedAt - startedAt`). Brief and orchestration run
   * before that wrapper and are **not** included — this is codegen SSE
   * read time only.
   */
  streamMs: number;
  tokenUsage?: { prompt?: number; completion?: number };
  preflightFileCount: number;
  scaffoldRetry: ScaffoldRetrySuggestion | null;
  finalizePath: { runDeepPath: boolean; reason: string };
  finalizeStepTelemetry: FinalizeStepTelemetryMap;
  autoFixFixCount: number;
  autoFixWarningCount: number;
  autoFixDependencyCount: number;
  autoFixRisk: AutofixRiskSummary;
  /**
   * Per-fixer utfall för den här körningen (`summarizeAutofixFixers`).
   * Persisteras i `meta.autofix.fixers` så frågan "vilken fixer ingriper
   * faktiskt, och hur ofta?" går att besvara med SQL i efterhand. Utan den
   * fanns bara `fixCount` (hur många fixar totalt) och `riskyFixerIds` (vilka
   * riskklassade fixers som rörde koden, utan antal) — vilket gjorde det
   * omöjligt att se vilka av de ~50 fixarna som bär sin vikt. Ephemer
   * event-bus/devLog-data överlever inte serverless, så DB är enda durabla
   * ytan. Tom lista skrivs INTE (samma meta-hygien som `selectedDossierIds`).
   *
   * Sedan 2026-08-01 ingår även post_merge-lanen (`repairGeneratedFiles` i
   * finalize-preflight, lane-taggad `post_merge`) — den mutera(de) persistade
   * filer helt osynligt i prod (layout-provider-fixer, chat e8bd3ba6).
   * `fixCount`/riskfälten är fortsatt Normalize-lanen enbart.
   */
  autoFixFixers?: AutofixFixerSummary[];
  /**
   * SM-135, advisory: nearly invisible button labels the check found and left
   * as they were (`findUnreadableButtons`). Persisted in
   * `meta.buttonContrast` only when something was found, so whether the
   * failure occurs in real builds can be answered with SQL.
   */
  buttonContrastFindings?: ButtonContrastFinding[];
  /**
   * Files where the merge kept the previous version and discarded what the
   * model wrote. Until 2026-11-30 this reached only the chat sentence and the
   * SSE `done` event, so a prod investigation could not see that a requested
   * page had been thrown away (chat 92c84c88). Persisted in `meta.mergeGuard`
   * only when something was kept.
   */
  rejectedShrinks?: ReadonlyArray<{ file: string; previousSize: number; newSize: number }>;
  rejectedStructural?: ReadonlyArray<{
    file: string;
    droppedElements: ReadonlyArray<{ kind: string }>;
  }>;
  verifierBlocked: boolean;
  verifierBlockingFindings: Array<{ id: string; detail: string }>;
  preflightIssueCount: number;
  finalizedPreviewFileCount: number;
  unresolvedImportFallbackUsed: boolean;
  buildSpec?: BuildSpec | null;
  resolvedTier?: CanonicalModelId;
  orchestrationStreamMeta: Record<string, unknown> | null | undefined;
  customerRenderSource?: { versionId: string; filesRevision: string };
  /**
   * Fas 0 telemetri-hygien: id:n för de dossiers som faktiskt valdes för
   * denna generation. Persisteras i `meta.selectedDossierIds` (ingen ny
   * kolumn — `control-stats.mjs` läser redan `meta->...`). En tom lista
   * skrivs INTE så meta hålls rent och historiska rader förblir jämförbara.
   */
  selectedDossierIds?: string[] | null;
}): Promise<string | null> {
  const {
    chatId,
    versionId,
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
    previewBlockingReason,
    startedAt,
    streamMs,
    tokenUsage,
    preflightFileCount,
    scaffoldRetry,
    finalizePath,
    finalizeStepTelemetry,
    autoFixFixCount,
    autoFixWarningCount,
    autoFixDependencyCount,
    autoFixRisk,
    autoFixFixers,
    buttonContrastFindings,
    rejectedShrinks,
    rejectedStructural,
    verifierBlocked,
    verifierBlockingFindings,
    preflightIssueCount,
    finalizedPreviewFileCount,
    unresolvedImportFallbackUsed,
    buildSpec,
    resolvedTier,
    orchestrationStreamMeta,
    selectedDossierIds,
  } = params;
  try {
    const telemetryMeta: Record<string, unknown> = {
      finalizePath: finalizePath.runDeepPath ? "full" : "light",
      finalizePathReason: finalizePath.reason,
      // See `streamMs` param JSDoc — direct measure at stream→finalize boundary.
      streamMs: Math.max(0, streamMs),
      postStreamSteps: finalizeStepTelemetry,
      repairPassIndex,
      deployment: readDeploymentStamp(),
      ...(params.customerRenderSource ? { customerRenderSource: params.customerRenderSource } : {}),
      autofix: {
        fixCount: autoFixFixCount,
        warningCount: autoFixWarningCount,
        dependencyCount: autoFixDependencyCount,
        safeFixCount: autoFixRisk.safeFixCount,
        riskyFixCount: autoFixRisk.riskyFixCount,
        riskyFixerIds: autoFixRisk.riskyFixerIds,
        ...(autoFixFixers && autoFixFixers.length > 0
          ? { fixers: autoFixFixers }
          : {}),
      },
      preflight: {
        previewBlocked: hasPreviewBlockingPreflightErrors,
        verificationBlocked: hasVerificationBlockingErrors,
        verifierBlocked,
        verifierBlockingFindingCount: verifierBlockingFindings.length,
        issueCount: preflightIssueCount,
        previewFileCount: finalizedPreviewFileCount,
        unresolvedImportFallbackUsed,
      },
    };
    if (buildSpec) {
      telemetryMeta.buildSpec = {
        ...(buildSpec.initBuildChoices && { initBuildChoices: buildSpec.initBuildChoices }),
        generationMode: buildSpec.generationMode,
        changeScope: buildSpec.changeScope,
        qualityTarget: buildSpec.qualityTarget,
        stage: buildSpec.stage,
        verificationPolicy: buildSpec.verificationPolicy,
        contextPolicy: buildSpec.contextPolicy,
        scaffoldId: buildSpec.scaffoldId,
        stylePack: buildSpec.stylePack,
      };
    }
    if (resolvedTier && isCanonicalModelId(resolvedTier)) {
      telemetryMeta.phaseRouting = getPhaseRoutingSummary(resolvedTier);
    }
    const tls = orchestrationStreamMeta?.templateLibrarySearch;
    if (tls && typeof tls === "object") {
      telemetryMeta.templateLibrarySearch = tls;
    }

    // Fas 0 telemetri-hygien: dossier-val. Skriv bara när något valdes så
    // att `meta` inte fylls med tomma arrayer (historiska rader utan nyckeln
    // ska förbli jämförbara med "ingen dossier").
    if (selectedDossierIds && selectedDossierIds.length > 0) {
      telemetryMeta.selectedDossierIds = selectedDossierIds;
    }

    // Plan 2026-12-08 §5.6, D2: the turn's capabilities fell to the safe
    // default, and why (`/admin/grundval` reads it). Written only then.
    const interpretationFallback = orchestrationStreamMeta?.interpretationFallback;
    if (interpretationFallback && typeof interpretationFallback === "object") {
      telemetryMeta.interpretationFallback = interpretationFallback;
    }

    if (buttonContrastFindings && buttonContrastFindings.length > 0) {
      telemetryMeta.buttonContrast = {
        threshold: BUTTON_TEXT_MIN_CONTRAST,
        belowThreshold: buttonContrastFindings.length,
        findings: buttonContrastFindings
          .slice(0, 10)
          .map(({ file, line, tag, ratio }) => ({ file, line, tag, ratio })),
      };
    }

    const keptPreviousFiles = [
      ...(rejectedShrinks ?? []).map(({ file, previousSize, newSize }) => ({
        file,
        reason: "shrink" as const,
        previousSize,
        newSize,
      })),
      ...(rejectedStructural ?? []).map(({ file, droppedElements }) => ({
        file,
        reason: "structural" as const,
        droppedKinds: droppedElements.map((element) => element.kind),
      })),
    ];
    if (keptPreviousFiles.length > 0) {
      telemetryMeta.mergeGuard = { keptPreviousFiles: keptPreviousFiles.slice(0, 20) };
    }

    const discovery = orchestrationStreamMeta?.recipeDiscovery;
    const sources = orchestrationStreamMeta?.sources;
    // Registry sources the generator read join the pre-build receipt.
    const receipt = [...(Array.isArray(sources) ? sources : []), ...readRecipeSourceReceipt(discovery)];
    if (receipt.length > 0) {
      telemetryMeta.sources = receipt;
    }

    if (discovery && typeof discovery === "object") telemetryMeta.recipeDiscovery = discovery;

    const pruning = orchestrationStreamMeta?.dynamicContextPruning;
    if (pruning && typeof pruning === "object" && !Array.isArray(pruning)) {
      telemetryMeta.dynamicContextPruning = pruning;
    }

    const variantSelection = orchestrationStreamMeta?.variantSelection;
    if (variantSelection && typeof variantSelection === "object" && !Array.isArray(variantSelection)) {
      telemetryMeta.variantSelection = variantSelection;
    }

    const scaffoldSelectionMethod =
      scaffoldSelection && typeof scaffoldSelection.selectionMethod === "string"
        ? scaffoldSelection.selectionMethod
        : null;
    const scaffoldSelectionConfidence =
      scaffoldSelection && typeof scaffoldSelection.selectionConfidence === "string"
        ? scaffoldSelection.selectionConfidence
        : null;
    const briefInfluencedSelection =
      scaffoldSelection?.briefContextApplied === true;

    // Orchestrate-låst scaffold-variant för den här körningen. Samma källa
    // som runnerns autofix-läsning (`orchestrationStreamMeta.variantId`);
    // null för legacy-snapshots, eval och repair-only-vägar.
    const variantId =
      typeof orchestrationStreamMeta?.variantId === "string" &&
      orchestrationStreamMeta.variantId.trim().length > 0
        ? orchestrationStreamMeta.variantId
        : null;

    const telemetryRecord = await createGenerationTelemetryRecord({
      chatId,
      versionId,
      ...(params.assessedFilesJson !== undefined && { assessedFilesJson: params.assessedFilesJson }),
      scaffoldId: resolvedScaffold?.id ?? null,
      scaffoldSelectionMethod,
      scaffoldSelectionConfidence,
      briefInfluencedSelection,
      variantId,
      model,
      buildIntent: buildIntent ?? null,
      retryCount: repairPassIndex,
      autofixApplied: runAutofix,
      syntaxFixerUsed: syntaxResult.fixerUsed,
      preflightErrorCount: preflightErrors.length,
      preflightWarningCount: preflightWarnings.length,
      // M#pv1 (honest preview_success): this runs at finalize, BEFORE the
      // preview runtime is ever attempted, so it must NOT claim runtime success.
      // Old semantics `!hasPreviewBlockingPreflightErrors` meant "preflight did
      // not block preview" and was persisted as `true` even for versions whose
      // runtime later died (or was verifier-blocked) — a false-green.
      // New tri-state (readers already assume it — scaffold-scores.mjs
      // SAJ-49, backoffice `_preview_label`):
      //   - `false` : preflight blocked the preview → it cannot render (confirmed).
      //   - `null`  : pending — runtime not yet attempted/confirmed.
      // `recordPreviewRuntimeOutcomeForVersion` (post-finalize) upgrades this to
      // `true` on a real runtime-ready receipt, or `false` on preview failure /
      // verifier-block; a fresh boot that is never confirmed stays `null`.
      previewSuccess: hasPreviewBlockingPreflightErrors ? false : null,
      previewBlockingReason,
      // SAJ-59: distinguish preflight-block from verifier-only block.
      // Previously a verifier-only failure (e.g. ESLint via verifier-LLM,
      // not a preflight error) was persisted as `preflight_failed`, which
      // is misleading for backoffice/analytics queries that filter on
      // `quality_gate_result`. Tri-state now:
      //   - `preflight_failed` : preflight verification blocked
      //   - `verifier_failed`  : preflight passed, verifier blocked the row
      //   - `preflight_passed` : both clean
      qualityGateResult: (() => {
        if (!hasVerificationBlockingErrors) return "preflight_passed";
        const preflightVerificationFailed =
          params.hasPreflightVerificationErrors ?? !verifierBlocked;
        return preflightVerificationFailed ? "preflight_failed" : "verifier_failed";
      })(),
      durationMs: Date.now() - startedAt,
      promptTokens: tokenUsage?.prompt ?? null,
      completionTokens: tokenUsage?.completion ?? null,
      fileCount: preflightFileCount,
      // SAJ-57 (KNOWN GAP): `scaffoldRetryUsed` should mark "this generation
      // followed an earlier `scaffoldRetrySuggested` pivot". The signal does
      // not exist at this layer — `persist-telemetry` only sees the row that
      // SUGGESTS the retry, not the next generation that ACTS on it. As a
      // result both downstream consumers (`getHistoricalRetrySuccess` per
      // SAJ-38, and `scripts/db/scaffold-scores.mjs` `retry_count`) read
      // this column and currently always get `false`. A correct fix needs
      // upstream context (chat repair pipeline) to flag "this generation
      // is a retry attempt" and pass that flag in here. Leaving hardcoded
      // `false` to avoid false-positive signal until that wiring exists;
      // do NOT change to
      // `Boolean(scaffoldRetry)` — that would mean "row that suggested",
      // which inverts the column's semantics for consumers.
      scaffoldRetryUsed: false,
      scaffoldRetrySuggested: scaffoldRetry?.suggestedScaffoldId ?? null,
      meta: telemetryMeta,
    });
    return telemetryRecord && typeof telemetryRecord.id === "string"
      ? telemetryRecord.id
      : null;
  } catch (telemetryErr) {
    console.warn("[telemetry] Failed to write generation telemetry:", telemetryErr);
    return null;
  }
}
