import {
  markVersionRepairing,
  failVersionVerification,
  saveRepairedFiles,
  getChat,
  getVersionById,
  markVersionSupersededByRepair,
  renewVersionLease,
  resetVersionVerificationToPending,
} from "@/lib/db/chat-repository-pg";
import { holdVersionForIntegrationMigration } from "@/lib/db/chat-repository/version-lifecycle";
import type { RepairProvenance } from "@/lib/db/repair-files-payload";
import { getVersionFilesSnapshot } from "@/lib/gen/version-manager";
import { readRecurringPatternsForChat } from "@/lib/logging/recurring-patterns-reader";
import {
  buildExportableProject,
  chatUsesVerbatimRepo,
} from "@/lib/gen/export/build-exportable-project";
import type { PreviewLifecycleStage } from "@/lib/gen/build-spec";
import { parseCodeProject, serializeCodeProject, type CodeFile } from "@/lib/gen/parser";
import { collectBuiltTier3SdkModules } from "@/lib/integrations/tier3-sdk-deny";
import {
  customerFormReplacementDrift,
  isExclusiveHomepageContactFormOrder,
  prepareCustomerFormReplacement,
} from "@/lib/gen/context/customer-form-replacement";
import { readVersionSnapshotSource } from "@/lib/gen/context/version-snapshot-source";
import { parseStoredCodeFilesJson } from "@/lib/gen/stored-code-files";
import { createEngineVersionErrorLogs } from "@/lib/db/services/version-errors";
import { emit as emitBusEvent } from "@/lib/logging/event-bus";
import { devLogAppend } from "@/lib/logging/dev-log";
import { warnLog } from "@/lib/utils/debug";
import {
  fullProjectProtectedDroppedPaths,
  missingProtectedPathsPersistBlock,
  partitionGeneratedFilesForProtectedPaths,
  reinjectProtectedPathsFromFallback,
} from "@/lib/gen/scaffolds/protected-paths";
// Side-effect imports: wire default subscribers (devLog-mirror + DB
// sink) so every `version.verifier.done`/`version.build.error` emit
// below reaches both the legacy surfaces and the UI projection.
import "@/lib/logging/event-bus-subscribers";
import "@/lib/logging/event-bus-error-log-sink";
import { customerContactRegressed } from "../customer-render-evidence";
import { resolveUserRequestForVersion } from "../version-customer-order";
import { resolveSameSignalGateChecks } from "../quality-gate-checks";
import { RepairLedger } from "@/lib/gen/autofix/llm-repair-gate";
import { readServerRepairBudget, type ServerRepairBudgetSnapshot, type ServerRepairBudgetTarget } from "@/lib/db/services/server-repair-budget";
import {
  maybeAnalyzeVisualQAForPassedExportable,
  shouldPromoteAfterRepair,
} from "../preview-quality-gate";
import { qualityGateRefusedCode } from "../gate-code-refusal";
import { LEGACY_FALLBACK_MODEL_ID, resolveChatModelTier } from "@/lib/models/catalog";
import { resolvePhaseModel, resolvePhaseThinking } from "@/lib/models/phase-routing";
import { resolveAvailableModelTier } from "@/lib/models/tier-availability";
import {
  LLM_FIXER_RETRY_TIMEOUT_MS,
  LLM_FIXER_TIMEOUT_MS,
  SERVER_REPAIR_MAX_PASSES,
} from "@/lib/gen/defaults";
import {
  buildGroupedRepairErrorContext,
  buildRepairErrorContextLines,
  runRepairLoop,
  type RepairAttemptResult,
  type RepairCodeCheck,
  type RepairErrorManifest,
  type RunRepairLoopParams,
} from "../repair-loop";
import type { OurCostGuardRefusal } from "@/lib/db/services/our-cost-guard";
import {
  isCurrentIntegrationMigrationHold,
  isNonTerminalVerificationState,
} from "../stale-verification";
import {
  buildServerVerifyQualityGateMeta,
  buildServerVerifyRepairContextLines,
  buildServerRepairOutcomeMeta,
  collectLintAdvisories,
  compactVisualQAForQualityGateLog,
  resolveServerRepairOutcome,
  type ServerRepairEarlyStop,
  type ServerVerifyFailedOutput,
} from "../server-verify-log-meta";
import { resolvePostRepairFinalize } from "../server-repair-policy";
import { recordRepairPhaseSignal, withRepairPhaseSignal } from "../repair-phase-signal";
import { isRepairTargetHead } from "./lease";
import {
  evaluateServerOwnedF3Readiness,
  persistF3ReadinessHold,
  resolveSnapshotFilesRevision,
} from "./f3-readiness";

/**
 * Outcome of a server-repair loop run. `reverifyCurrent` is set when the
 * repair no-op'd because a concurrent user edit advanced `files_json` past the
 * snapshot the repair was based on (#260 Codex P2 `stale_base`). The caller MUST
 * return supersession to the chain coordinator rather than releasing/re-entering
 * from this helper. A lost lease/budget returns typed STOP, never a product failure.
 */
interface ServerRepairLoopOutcome {
  /** Lost/unproven ownership is not a product failure and must not be terminalized. */
  stop?: { reason: "lease_lost" | "repair_budget_unavailable" | "time_budget_exceeded"; retryable: true };
  /** Re-run the current row after the old repair context was superseded. */
  reverifyCurrent: boolean;
  /** Re-entry came from a full decision-context race, not a user file edit. */
  contextCasMiss: boolean;
  /** A revision-bound migration hold was durably persisted after repair. */
  integrationMigrationHoldApplied: boolean;
  /** Terminal migration outcome that must not be treated as an ordinary repair failure. */
  integrationMigrationStop?: "applied" | "cas_miss" | "unavailable" | null;
  /**
   * The repair was entered from a build/preview-start failure. When the repair
   * is superseded by a concurrent user edit, the caller's re-verify of the
   * CURRENT files (B) MUST keep `build` in its gate — re-verifying B with the
   * typecheck-only design-preview lane could false-green a still-broken build,
   * reintroducing exactly the case this change fixes (#260 Codex P2).
   */
  buildOriginated: boolean;
  /** The loop's check before any fixer call (`RepairCodeCheck`, SM-199 follow-up). */
  codeCheck?: RepairCodeCheck;
  /** The loop stopped without a repair because the fixer's provider failed. */
  fixerProviderFault?: true;
  /** PR E: the guard on our cost refused the fixer; the row was failed without a fixer call. */
  ourCostGuard?: OurCostGuardRefusal;
}

/** The row's summary when the guard on our cost refused the fixer (PR E). */
export const OUR_COST_GUARD_REPAIR_SUMMARY =
  "Server repair not run: the limit for repairs at our cost was reached. Nothing was charged.";

class RepairLeaseLost extends Error {}
class RepairDeadlineExceeded extends Error {}

export async function tryServerRepairLoop(params: {
  chatId: string;
  versionId: string;
  codeFiles: CodeFile[];
  /** Exact files_json the repair is based on (#260 / P2 #5 revision-binding). */
  baseFilesJson: string;
  /** Persisted revision for `baseFilesJson`; omitted by legacy callers. */
  baseFilesRevision?: string | null;
  /** Immutable edit provenance from the same row as baseFilesJson. */
  baseEditKind?: string | null;
  failedOutputs: ServerVerifyFailedOutput[];
  verifyLaneDurationMs: number;
  firstFailureCheck: string | null;
  jobStartedAt: string | null;
  jobFinishedAt: string | null;
  onRepairAvailable?: (payload: {
    versionId: string;
    summary: string | null;
    repairAvailableAt: string | null;
  }) => void;
  /** Distributed-lease owner id (Plan C). Undefined = legacy Set-only path. */
  runId?: string;
  /**
   * Version preview policy (F2 `"design"` / F3 `"integrations"`). Threaded into
   * `runRepairLoop` so the deterministic import-repair only (re)introduces
   * tier-3 backend SDK imports in F3. Omitted → F2-safe.
   */
  stage?: PreviewLifecycleStage;
  /**
   * #260 Codex P2 (forced build gate): the re-verify that spawned this loop was
   * intentionally build-originated (`forceBuildCheck`). OR this into the local
   * `buildOriginated` so a round where `build` passes but `typecheck` fails does
   * not drop `build` from the post-repair gate and false-green a still-broken
   * build. `triggerBuildErrorRepair` always passes `true`.
   */
  forceBuildGate?: boolean;
  /** Internal bound: the one fresh decision-context retry was already consumed. */
  contextRetryUsed?: boolean;
  /**
   * A3: absolut `Date.now()`-deadline som trädas ner i `runRepairLoop` så en
   * SYNKRON anropare (deploy-repair-endpointen) kan binda loopen till sin
   * route-`maxDuration`. Utelämnad → obundet (bakgrundskörning: server-verify /
   * post-finalize auto-repair, dagens beteende).
   */
  repairDeadlineEpochMs?: number;
  /** Fas 3 (RepairGate): shared ledger + scope for cross-lane dedupe. */
  repairLedger?: RepairLedger;
  repairScopeId?: string;
  /** Manual authority is request-local; it never initializes automatic capacity. */
  repairAuthority?: "automatic" | "manual";
  /**
   * L1: F3 snapshot context so post-repair readiness re-runs against the
   * repaired files before the post-repair gate / persist.
   */
  f3Readiness?: {
    parentVersionId: string | null;
    orchestrationSnapshot: unknown;
    projectId: string | null;
  } | null;
  /**
   * SM-003: optional deploy-repair stamp persisted with the envelope so the
   * HTTP route can bind idempotence to this failed deployment, not the
   * version-global `repair_available` flag.
   */
  repairProvenance?: RepairProvenance;
  /**
   * PR E: the guard on runs at our cost, asked once before the first fixer
   * pass (`RunRepairLoopParams.beforeFixer`). A refusal fails the row without
   * a fixer call and is returned as `ourCostGuard`.
   */
  beforeFixer?: RunRepairLoopParams["beforeFixer"];
}): Promise<ServerRepairLoopOutcome> {
  const {
    chatId,
    versionId,
    codeFiles,
    baseFilesJson,
    baseFilesRevision: suppliedBaseFilesRevision,
    baseEditKind = null,
    failedOutputs,
    verifyLaneDurationMs,
    firstFailureCheck,
    jobStartedAt,
    jobFinishedAt,
    onRepairAvailable,
    runId,
    stage,
    forceBuildGate = false,
    contextRetryUsed = false,
    repairDeadlineEpochMs,
    f3Readiness = null,
    repairProvenance,
    beforeFixer,
  } = params;
  const checkRepairDeadline = (deadline = repairDeadlineEpochMs) => {
    if (deadline !== undefined && Date.now() >= deadline) {
      throw new RepairDeadlineExceeded("Repair time budget exhausted");
    }
  };
  const boundedLlmTimeout = (phaseCapMs: number) => {
    if (repairDeadlineEpochMs === undefined) return phaseCapMs;
    const remainingMs = repairDeadlineEpochMs - Date.now();
    if (remainingMs <= 0) throw new RepairDeadlineExceeded("Repair time budget exhausted");
    return Math.min(phaseCapMs, remainingMs);
  };
  const renewHeldLease = async () => {
    if (runId && await renewVersionLease(versionId, runId).catch(() => false) !== true) {
      throw new RepairLeaseLost("Repair lease lost or unavailable");
    }
    checkRepairDeadline();
  };
  let repairLedger: RepairLedger;
  let repairScopeId: string;
  let serverRepairBudget: { target: ServerRepairBudgetTarget; consumed: ServerRepairBudgetSnapshot["consumed"] } | undefined;
  if (params.repairAuthority === "manual") {
    repairLedger = params.repairLedger ?? new RepairLedger();
    repairScopeId = params.repairScopeId ?? `${versionId}:server-repair`;
  } else {
    // No synthetic revision, fresh ledger or caller-provided scope can authorize automatic payment.
    if (!runId || !suppliedBaseFilesRevision) return {
      stop: { reason: "repair_budget_unavailable", retryable: true }, reverifyCurrent: false,
      contextCasMiss: false, buildOriginated: params.forceBuildGate === true || params.firstFailureCheck === "build" ||
        params.failedOutputs.some((output) => output.check === "build"), integrationMigrationHoldApplied: false,
    };
    const target = { chatId, versionId, runId, filesRevision: suppliedBaseFilesRevision };
    const budget = await readServerRepairBudget(target).catch(() => null);
    if (!budget || budget.status !== "ready") return {
      stop: { reason: "repair_budget_unavailable", retryable: true }, reverifyCurrent: false,
      contextCasMiss: false, buildOriginated: params.forceBuildGate === true || params.firstFailureCheck === "build" ||
        params.failedOutputs.some((output) => output.check === "build"), integrationMigrationHoldApplied: false,
    };
    repairScopeId = budget.snapshot.scopeId;
    repairLedger = RepairLedger.hydrate(chatId, repairScopeId, [...budget.snapshot.finalize, ...budget.snapshot.consumed]);
    serverRepairBudget = { target: { ...target, scopeId: repairScopeId }, consumed: budget.snapshot.consumed };
  }
  const verifyContext = {
    verifyLaneDurationMs,
    firstFailureCheck,
    jobStartedAt,
    jobFinishedAt,
  };
  const hadQualityGateFailures = failedOutputs.length > 0;
  // #260 Codex P2 (build-origin false-green): the repair was entered from a
  // build/preview-start failure. Check ALL original failures, not just
  // `firstFailureCheck`: when typecheck AND build both failed, `firstFailureCheck`
  // is "typecheck", yet the build must still be re-run — both in the post-repair
  // gate below AND in the caller's post-supersede re-verify of the current files.
  // `forceBuildGate` carries an intentionally build-originated re-verify so a
  // round that only re-fails on typecheck cannot drop `build` from the gate.
  const buildOriginated =
    forceBuildGate ||
    failedOutputs.some((output) => output.check === "build") ||
    firstFailureCheck === "build";
  const baseFilesRevision =
    suppliedBaseFilesRevision ?? resolveSnapshotFilesRevision({ filesJson: baseFilesJson });
  let integrationMigrationHoldApplied = false;
  let integrationMigrationStop: ServerRepairLoopOutcome["integrationMigrationStop"] = null;
  let reverifyCurrent = false;
  // #260 Codex P2 (repair-vs-edit finalize): set when saveRepairedFiles no-ops
  // because a concurrent user edit advanced files_json past the repaired-from
  // snapshot. Used after the loop to skip failVersionVerification so the user's
  // newer edit is never finalized as failed from a stale repair(A).
  let staleBaseNoOp = false;
  // SM-034: set when fallback reinject could not restore a dropped protected
  // path. The version must not be saved; the existing fail channel names the file.
  // Holder object so TS control-flow does not treat the nested-closure write as
  // unreachable and narrow a `let` initialized to `null` down to `never`.
  const missingProtectedGate: {
    block: NonNullable<ReturnType<typeof missingProtectedPathsPersistBlock>> | null;
  } = { block: null };

  await markVersionRepairing(versionId, undefined, runId).catch(() => null);
  // NOTE: intentionally NOT emitting version.repair.started/passIndex here.
  // Surfacing bounded "Reparerar X/2" for the server-verify auto-repair path
  // would require a terminal bus event when the loop finishes — but its
  // success outcome is `repair_available` (awaiting accept), which has no clean
  // terminal phase in the bus lifecycle, so emitting repair.started alone would
  // strand the projection in `repairing` (Bugbot #340). The finalize-runner
  // repair path DOES emit + settle, so the UI progress works there. Wiring the
  // server-verify path is tracked as a follow-up (needs a repair_available
  // bus-settle). See BUG-SWARM-BACKLOG.md.

  // Same verbatim rule as the verify lane: imported repos are gated on the
  // project as-is, never a scaffold-merged variant.
  const repairVerbatimRepo = await chatUsesVerbatimRepo(chatId);
  const exportable = await buildExportableProject(codeFiles, {
    verbatimRepo: repairVerbatimRepo,
  });
  const initialContent = serializeCodeProject(exportable);
  const originatingChat = await getChat(chatId).catch(() => null);
  const orderVersion = originatingChat?.messages?.length
    ? await getVersionById(versionId).catch(() => null) : null;
  const originalCustomerOrder = orderVersion?.chat_id === chatId
    ? resolveUserRequestForVersion({ messages: originatingChat?.messages ?? [],
        versionMessageId: orderVersion.message_id, versionCreatedAt: orderVersion.created_at,
        versionId, versionEditKind: orderVersion.edit_kind, allowLatestFallback: false }).text
    : "";
  const orderMessage = originatingChat?.messages?.find((message) =>
    message.id === orderVersion?.message_id && message.chat_id === chatId && message.role === "assistant");
  const snapshotSource = readVersionSnapshotSource(orderMessage?.ui_parts, versionId);
  const sourceRef = snapshotSource?.contactFormEdit || isExclusiveHomepageContactFormOrder(originalCustomerOrder)
    ? snapshotSource : undefined;
  const sourceVersion = sourceRef ? await getVersionById(sourceRef.versionId).catch(() => null) : null;
  const sourceFiles = sourceVersion && orderVersion && sourceVersion.chat_id === chatId &&
    sourceVersion.version_number < orderVersion.version_number && sourceVersion.files_revision === sourceRef?.filesRevision
    ? parseStoredCodeFilesJson(sourceVersion.files_json)
    : null;
  const formReplacement = sourceFiles
    ? prepareCustomerFormReplacement(originalCustomerOrder, sourceFiles, sourceRef?.contactFormEdit)
    : null;

  async function tryPromoteAfterGate(
    projectContent: string,
    method: "deterministic" | "llm",
    options?: { verifyDeadlineEpochMs?: number },
  ): Promise<RepairAttemptResult<{ reason: string; holdResult: string | null }>> {
    // Codex P2 (renew before the post-repair gate): the per-pass onBeforePass
    // renewal only covers the LLM passes. shouldPromoteAfterRepair below runs a
    // preview-host verify that can take up to 300s, after which the
    // renew-before-save fires. Since renewVersionLease refuses expired leases,
    // a slow gate could otherwise expire the lease and no-op a valid
    // saveRepairedFiles. Renew here so the gate window is covered too.
    await renewHeldLease();
    // Terminal persist block: a prior pass already lacked a protected path
    // (emitted-and-dropped or never mentioned). Returning false alone lets
    // the loop retry; refuse every subsequent persist in this run so the
    // version cannot be both saved and later failed from the holder.
    if (missingProtectedGate.block) {
      return { promoted: false };
    }
    const rawRepairedFiles = parseCodeProject(projectContent).files;
    // Block the server-repair bypass of SCAFFOLD_PROTECTED_PATHS: even if
    // the LLM regenerates `app/api/placeholder/route.ts` (the JSX-in-`.ts`
    // failure mode that motivated the protected set) and the quality gate
    // happens to pass, never persist the LLM version. Re-inject the path
    // from `codeFiles` (the pre-repair persisted version) which already
    // carries the canonical scaffold/previous content. See
    // `@/lib/gen/scaffolds/protected-paths` for context.
    const protectedPartition = partitionGeneratedFilesForProtectedPaths(rawRepairedFiles);
    const reinjection = reinjectProtectedPathsFromFallback({
      kept: protectedPartition.kept,
      droppedPaths: fullProjectProtectedDroppedPaths(
        rawRepairedFiles,
        protectedPartition.dropped,
      ),
      fallbackFiles: codeFiles,
    });
    const repairedFiles = reinjection.files;
    if (sourceRef && (!sourceFiles || !formReplacement ||
        customerFormReplacementDrift(formReplacement, sourceFiles, repairedFiles, codeFiles).length)) {
      warnLog("engine", "Server repair would violate the ordered contact form replacement", { chatId, versionId, method });
      return { promoted: false };
    }
    if (customerContactRegressed(originalCustomerOrder, codeFiles, repairedFiles)) {
      warnLog("engine", "Server repair would remove an explicitly preserved contact", { chatId, versionId, method });
      return { promoted: false };
    }
    if (stage === "integrations" && f3Readiness) {
      const repairedFilesJson = JSON.stringify(repairedFiles);
      const repairedRevision = resolveSnapshotFilesRevision({
        filesJson: repairedFilesJson,
      });
      const readiness = await evaluateServerOwnedF3Readiness({
        chatId,
        versionId,
        parentVersionId: f3Readiness.parentVersionId,
        filesRevision: repairedRevision,
        preloadedFiles: repairedFiles,
        orchestrationSnapshot: f3Readiness.orchestrationSnapshot,
        projectId: f3Readiness.projectId,
      });
      if (!readiness.ready) {
        if (readiness.reason === "integration_migration_required") {
          const holdResult = await holdVersionForIntegrationMigration(
            versionId,
            {
              verificationState: "repairing",
              filesRevision: baseFilesRevision,
              filesJson: baseFilesJson,
              editKind: baseEditKind,
              orchestrationSnapshot: f3Readiness.orchestrationSnapshot,
            },
            runId,
          );
          integrationMigrationHoldApplied = holdResult === "applied";
          integrationMigrationStop = holdResult ?? "unavailable";
          if (holdResult === "applied") {
            await persistF3ReadinessHold({
              chatId,
              versionId,
              filesRevision: baseFilesRevision,
              result: readiness,
              at: "after_repair",
            });
          }
          if (holdResult === "cas_miss") {
            const current = await getVersionFilesSnapshot(versionId).catch(() => null);
            const currentIsHold = Boolean(
              current &&
                isCurrentIntegrationMigrationHold({
                  release_state: current.releaseState,
                  verification_state: current.verificationState,
                  verification_summary: current.verificationSummary,
                  files_revision: current.filesRevision,
                }),
            );
            if (
              current &&
              current.files.length > 0 &&
              !currentIsHold &&
              isNonTerminalVerificationState(current.verificationState)
            ) {
              if (contextRetryUsed) {
                if (
                  current.verificationState === "verifying" ||
                  current.verificationState === "repairing"
                ) {
                  await resetVersionVerificationToPending(
                    versionId,
                    "Provider decision context changed after repair; retry the current version.",
                    runId,
                    {
                      expected: {
                        filesJson: current.filesJson,
                        filesRevision: current.filesRevision,
                        editKind: current.editKind,
                        verificationState: current.verificationState,
                        releaseState: "draft",
                        verificationSummary: current.verificationSummary,
                      },
                      preserveRepairPayload: current.verificationState === "repairing",
                    },
                  );
                }
              } else {
                reverifyCurrent = true;
              }
            } else {
              integrationMigrationStop = "unavailable";
            }
          }
          return {
            promoted: false,
            stop: true,
            payload: {
              reason: "integration_migration_required",
              holdResult,
            },
          };
        } else {
          await persistF3ReadinessHold({
            chatId,
            versionId,
            filesRevision: repairedRevision,
            result: readiness,
            at: "after_repair",
          });
        }
        return { promoted: false };
      }
    }
    if (
      protectedPartition.dropped.length > 0 ||
      reinjection.reinjected.length > 0 ||
      reinjection.stillMissing.length > 0
    ) {
      const droppedPaths = protectedPartition.dropped.map((f) => f.path);
      warnLog(
        "engine",
        "Scaffold-protected paths emitted by repair LLM — dropped from saveRepairedFiles input",
        {
          chatId,
          versionId,
          droppedPaths,
          reinjected: reinjection.reinjected,
          stillMissing: reinjection.stillMissing,
          branch: "server-repair",
          method,
        },
      );
      devLogAppend("in-progress", {
        type: "scaffold-protected-overwrite-blocked",
        chatId,
        versionId,
        branch: "server-repair",
        method,
        droppedPaths,
        reinjected: reinjection.reinjected,
        stillMissing: reinjection.stillMissing,
      });
    }
    const persistBlock = missingProtectedPathsPersistBlock(reinjection.stillMissing, {
      verbatimRepo: repairVerbatimRepo,
    });
    if (persistBlock) {
      missingProtectedGate.block = persistBlock;
      await createEngineVersionErrorLogs([
        {
          chatId,
          versionId,
          level: "warning",
          category: "server-repair",
          message: persistBlock.failSummary,
          meta: {
            stillMissing: persistBlock.stillMissing,
            method,
            promoted: false,
            serverOwned: true,
          },
        },
      ]).catch((err) => {
        console.warn("[server-verify] Failed to persist stillMissing protected-path log:", err);
      });
      return { promoted: false };
    }
    const exportableForGate = await buildExportableProject(repairedFiles, {
      verbatimRepo: repairVerbatimRepo,
    });
    const verifyDeadlineEpochMs = repairDeadlineEpochMs === undefined ? options?.verifyDeadlineEpochMs
      : Math.min(repairDeadlineEpochMs, options?.verifyDeadlineEpochMs ?? Infinity);
    checkRepairDeadline(verifyDeadlineEpochMs);
    const decision = await withRepairPhaseSignal(
      { chatId, versionId, phase: "preview_verify" },
      () =>
        shouldPromoteAfterRepair({
          chatId,
          versionId,
          exportable: exportableForGate,
          hadQualityGateFailures,
          // Fas 3 same-signal-kontrakt: the post-repair gate must re-run every
          // check that originally failed — a repair is only "repaired" when the
          // SAME signal passes again. Union of the base lane (#260 build-origin
          // escalation, #291 F3 integrations lane) and the origin failed checks.
          checks: resolveSameSignalGateChecks({
            originFailedChecks: failedOutputs.map((output) => output.check),
            buildOriginated,
            stage,
          }),
          verifyDeadlineEpochMs,
        }),
    );
    const visualQA = maybeAnalyzeVisualQAForPassedExportable({
      exportable: exportableForGate,
      results: decision.results,
      onError: (vqaErr) => {
        console.warn("[server-verify] Post-repair visual QA error (non-fatal):", vqaErr);
      },
    });
    const visualQAMeta = visualQA ? compactVisualQAForQualityGateLog(visualQA) : undefined;
    const postRepairLintAdvisories = collectLintAdvisories(decision.results);
    let promoted = false;
    if (decision.promote) {
      if (!(await isRepairTargetHead(chatId, versionId))) {
        await markVersionSupersededByRepair(versionId, null, runId).catch(() => null);
        await createEngineVersionErrorLogs([
          {
            chatId,
            versionId,
            level: "warning",
            category: "server-verify:superseded",
            message: "Post-repair promotion skipped because a newer version already exists.",
            meta: {
              method,
              serverOwned: true,
            },
          },
        ]).catch(() => null);
        return { promoted: false };
      }
      const filesJson = JSON.stringify(repairedFiles);
      const msg =
        method === "deterministic"
          ? "Server repair passed quality gate (deterministic). Awaiting acceptance."
          : "Server repair passed quality gate (LLM). Awaiting acceptance.";
      // Renew the lease right before persisting: a long repair loop may have run
      // past the TTL. Renew re-extends it while we still own it (run_id +
      // status='running'); if another run took over, saveRepairedFiles's
      // lease-conditioned write no-ops, so we never clobber a newer repair.
      await renewHeldLease();
      const saveResult = await saveRepairedFiles(
        versionId,
        filesJson,
        msg,
        runId,
        baseFilesJson,
        repairProvenance,
      ).catch((err) => {
        console.warn("[server-verify] Failed to save repaired version files:", err);
        return { status: "failed" as const };
      });
      if (saveResult.status === "stale_base") {
        staleBaseNoOp = true;
      }
      const saved = saveResult.status === "saved" ? saveResult.version : null;
      promoted = Boolean(saved);
      if (saved && onRepairAvailable) {
        onRepairAvailable({
          versionId: saved.id,
          summary: saved.verification_summary,
          repairAvailableAt: saved.repair_available_at,
        });
      }
    }
    const lintAdvisoryPromoted = promoted && postRepairLintAdvisories.length > 0;
    if (lintAdvisoryPromoted) {
      try {
        emitBusEvent({
          t: "version.degraded",
          versionId,
          chatId,
          kind: "lint_advisory",
          message: "Post-repair ReleaseGate godkändes med ESLint-varningar (advisory).",
          meta: {
            advisoryChecks: ["lint"],
            warningCount: postRepairLintAdvisories.reduce(
              (sum, result) => sum + (result.warningCount ?? 0),
              0,
            ),
          },
        });
      } catch {
        // Telemetry only — never invalidate a verified repair candidate.
      }
    }
    await createEngineVersionErrorLogs([
      {
        chatId,
        versionId,
        level: promoted ? (lintAdvisoryPromoted ? "warning" : "info") : "warning",
        category: "preflight:quality-gate",
        message: promoted
          ? lintAdvisoryPromoted
            ? `Post-repair quality gate passed with lint warnings (advisory, ${method}); repair is ready for acceptance.`
            : `Post-repair quality gate passed (${method}); repair is ready for acceptance.`
          : decision.promote
            ? `Post-repair quality gate passed but repair could not be saved (${method}).`
            : "Post-repair quality gate did not pass; not promoting.",
        meta: buildServerVerifyQualityGateMeta({
          passed: promoted,
          advisory: lintAdvisoryPromoted,
          advisoryChecks: lintAdvisoryPromoted ? ["lint"] : [],
          results: decision.results,
          verifyLaneDurationMs: decision.verifyLaneDurationMs,
          firstFailureCheck: decision.firstFailureCheck,
          jobStartedAt: decision.jobStartedAt,
          jobFinishedAt: decision.jobFinishedAt,
          repass: true,
          method,
          promoted,
          visualQA: visualQAMeta,
          errorManifest: groupedRepairContext.errorManifest,
        }),
      },
    ]).catch((err) => {
      console.warn("[server-verify] Failed to persist post-repair quality gate log:", err);
    });
    // The gate refused the code itself: a failed check that is neither
    // advisory nor our tooling's (`repairable: false`, or an install that
    // failed on our timeout, network, memory, a kill or no output), as the
    // repair route reads it.
    const codeRefused = !decision.promote && qualityGateRefusedCode(decision.results);
    return { promoted, ...(codeRefused && { codeRefused: true as const }) };
  }

  const originatingTier = resolveChatModelTier(originatingChat);
  // Bug 01#3 (2026-04-22 audit): fallback till default-tier (pro) när chat-
  // modellen inte mappar till en känd canonical tier. Tidigare blev fixerModel
  // `undefined` och runLlmFixer använde sin interna default — det bröt
  // förutsägbarheten i manifestens phaseRouting (reparation och fas 2 kunde
  // köra på olika tiers utan att det syntes i logs).
  // En sparad Claude-nivå repareras på sin reservnivå om Claude-nyckeln saknas.
  const fixerTier = resolveAvailableModelTier(originatingTier ?? LEGACY_FALLBACK_MODEL_ID).tier;
  const fixerModel = resolvePhaseModel(fixerTier, "fixer").modelId;
  const fixerThinking = resolvePhaseThinking(fixerTier, "fixer");

  const repairLogContext = buildRepairLogContextLines({
    failedOutputs,
    verifyLaneDurationMs,
    firstFailureCheck,
    jobStartedAt,
    jobFinishedAt,
    initialContent,
  });
  const groupedRepairContext = {
    errorManifest: repairLogContext.errorManifest,
  };

  // Fas 3 (base-aware tidig abort): checked by the loop at every pass start
  // and before the final gate. Detects BOTH superseded flavors:
  //   - a NEWER VERSION row exists (repair target is no longer the latest) —
  //     the existing promote path would mark it superseded AFTER doing all the
  //     work; abort early instead;
  //   - `files_json` advanced past the base snapshot (concurrent user edit) —
  //     the base-bound save would no-op (`stale_base`) after the work is done.
  let supersededKind: "newer_version" | "files_advanced" | null = null;
  const shouldAbortSuperseded = async (): Promise<boolean> => {
    if (supersededKind) return true;
    if (!(await isRepairTargetHead(chatId, versionId))) {
      supersededKind = "newer_version";
      return true;
    }
    const current = await getVersionFilesSnapshot(versionId).catch(() => null);
    if (current && current.filesJson !== baseFilesJson) {
      supersededKind = "files_advanced";
      return true;
    }
    return false;
  };

  let loopResult: Awaited<ReturnType<typeof runRepairLoop<{ reason: string; holdResult: string | null }>>>;
  try {
  loopResult = await runRepairLoop({
    initialContent,
    chatId,
    stage,
    // The saved version's own files (not the scaffold-merged export): what
    // finalize let through is the integration wiring that is already built.
    builtSdkModules: collectBuiltTier3SdkModules(codeFiles),
    verbatimRepo: repairVerbatimRepo,
    failedOutputs,
    contextLines: repairLogContext.contextLines,
    // Global budget (manifest `repairPolicies.serverRepairPasses`, default 2).
    maxLlmPasses: SERVER_REPAIR_MAX_PASSES,
    // Resolve remaining time at each attempt, including an intra-pass retry.
    get llmTimeoutMs() { return boundedLlmTimeout(LLM_FIXER_TIMEOUT_MS); },
    get llmRetryTimeoutMs() { return boundedLlmTimeout(LLM_FIXER_RETRY_TIMEOUT_MS); },
    // A3: bunden till anroparens route-maxDuration för synkron deploy-repair;
    // undefined för bakgrundskörning (obundet, dagens beteende).
    repairDeadlineEpochMs,
    fixerModel,
    fixerThinking: fixerThinking?.thinking,
    fixerReasoningEffort: fixerThinking?.reasoningEffort,
    fixerReasoningMode: fixerThinking?.reasoningMode,
    recurringPatterns: readRecurringPatternsForChat(chatId),
    hasActionableErrorContext: hadQualityGateFailures,
    repairLedger,
    repairScopeId,
    shouldAbortSuperseded,
    serverRepairBudget,
    onBeforePass: async () => {
      await renewHeldLease();
    },
    onPhaseSignal: (event) =>
      recordRepairPhaseSignal({
        chatId,
        versionId,
        phase: event.phase,
        event: event.event,
        durationMs: event.durationMs,
        startedAt: event.startedAt,
        finishedAt: event.finishedAt,
        passIndex: event.passIndex,
      }),
    onAttemptPromotion: tryPromoteAfterGate,
    ...(beforeFixer && { beforeFixer }),
  });
  } catch (error) {
    if (!(error instanceof RepairLeaseLost) && !(error instanceof RepairDeadlineExceeded)) throw error;
    return { stop: { reason: error instanceof RepairDeadlineExceeded ? "time_budget_exceeded" : "lease_lost", retryable: true }, reverifyCurrent: false,
      contextCasMiss: false, buildOriginated, integrationMigrationHoldApplied: false };
  }
  // SM-199 follow-up: what the loop saw before and during its fixer calls,
  // for the deploy repair's billing (`triggerBuildErrorRepair`).
  const loopSignals = {
    ...(loopResult.codeCheck && { codeCheck: loopResult.codeCheck }),
    ...(loopResult.fixerProviderFault && { fixerProviderFault: true as const }),
    ...(loopResult.ourCostGuard && { ourCostGuard: loopResult.ourCostGuard }),
  };

  if (!loopResult.promoted && !loopResult.stopped && repairDeadlineEpochMs !== undefined &&
      (Date.now() >= repairDeadlineEpochMs || loopResult.earlyStopReason === "time_budget_exceeded")) {
    return { stop: { reason: "time_budget_exceeded", retryable: true }, reverifyCurrent: false,
      contextCasMiss: false, buildOriginated, integrationMigrationHoldApplied: false, ...loopSignals };
  }
  if (loopResult.stopped) {
    return {
      reverifyCurrent,
      contextCasMiss: reverifyCurrent,
      buildOriginated,
      integrationMigrationHoldApplied,
      integrationMigrationStop,
      ...loopSignals,
    };
  }

  if (loopResult.promoted) {
    logRepairOutcome(
      chatId,
      versionId,
      loopResult.method ?? "llm",
      true,
      loopResult.llmPasses,
      0,
      undefined,
      verifyContext,
      fixerModel,
      loopResult.errorManifest,
    );
    return {
      reverifyCurrent: false,
      contextCasMiss: false,
      buildOriginated,
      integrationMigrationHoldApplied: false,
      ...loopSignals,
    };
  }

  // Fas 3 (base-aware tidig abort): the loop stopped because the version got
  // superseded mid-repair. Resolve per flavor:
  //  - newer_version: mark the row superseded (the same terminal state the
  //    promote path would have reached AFTER wasting the remaining budget) and
  //    log the canonical `superseded_by_newer_version` outcome. No re-verify —
  //    the newer version owns its own verify lifecycle.
  //  - files_advanced: identical semantics to a stale-base no-op — fall through
  //    via `staleBaseNoOp` so the caller re-verifies the CURRENT files (B).
  if (!loopResult.promoted && loopResult.earlyStopReason === "superseded") {
    if (supersededKind === "newer_version") {
      await markVersionSupersededByRepair(versionId, null, runId).catch(() => null);
      await createEngineVersionErrorLogs([
        {
          chatId,
          versionId,
          level: "warning",
          category: "server-verify:superseded",
          message:
            "Server repair aborted early: a newer version exists, so the repair result would be discarded.",
          meta: { serverOwned: true, supersededKind },
        },
      ]).catch(() => null);
      logRepairOutcome(
        chatId,
        versionId,
        "llm",
        false,
        loopResult.llmPasses,
        loopResult.remainingErrors,
        loopResult.earlyStopReason,
        verifyContext,
        fixerModel,
        loopResult.errorManifest,
      );
      return {
        reverifyCurrent: false,
        contextCasMiss: false,
        buildOriginated,
        integrationMigrationHoldApplied: false,
        ...loopSignals,
      };
    }
    staleBaseNoOp = true;
  }

  // #260 Codex P2 (stale-base before fail): a non-promoted repair never reached
  // saveRepairedFiles, so `staleBaseNoOp` can still be false even if a concurrent
  // user edit advanced files_json past the snapshot this repair was based on.
  // Re-read the current snapshot and treat a changed files_json as a stale-base
  // no-op so we re-verify the current files (B) on a fresh lease instead of
  // finalizing B as failed from this stale repair(A).
  if (!loopResult.promoted && !staleBaseNoOp) {
    const currentSnapshot = await getVersionFilesSnapshot(versionId).catch(() => null);
    if (currentSnapshot && currentSnapshot.filesJson !== baseFilesJson) {
      staleBaseNoOp = true;
    }
  }

  const finalizeAction = resolvePostRepairFinalize({
    staleBaseNoOp,
    remainingErrors: loopResult.remainingErrors,
  });

  if (missingProtectedGate.block && finalizeAction !== "skip_stale_base") {
    await failVersionVerification(
      versionId,
      missingProtectedGate.block.failSummary,
      runId,
    ).catch(() => null);
    logRepairOutcome(
      chatId,
      versionId,
      loopResult.method ?? "llm",
      false,
      loopResult.llmPasses,
      loopResult.remainingErrors,
      loopResult.earlyStopReason,
      verifyContext,
      fixerModel,
      loopResult.errorManifest,
    );
    return {
      reverifyCurrent: false,
      contextCasMiss: false,
      buildOriginated,
      integrationMigrationHoldApplied: false,
      ...loopSignals,
    };
  }

  // PR E: the guard on our cost refused the fixer. The row ends as after a
  // fixer that could not repair it, without any fixer call; the caller settles
  // the run as ours (its own `codeCheck` says no code error was shown).
  if (loopResult.ourCostGuard && finalizeAction !== "skip_stale_base") {
    await failVersionVerification(versionId, OUR_COST_GUARD_REPAIR_SUMMARY, runId).catch(() => null);
    return {
      reverifyCurrent: false,
      contextCasMiss: false,
      buildOriginated,
      integrationMigrationHoldApplied: false,
      ...loopSignals,
    };
  }

  if (finalizeAction === "skip_stale_base") {
    // #260 Codex P2: a concurrent user edit advanced files_json past snapshot A
    // while this repair ran, so saveRepairedFiles no-op'd by design. Do NOT
    // failVersionVerification — that would finalize the user's newer edit B as
    // failed from a stale repair(A). Signal the caller to re-verify the current
    // files (B) on a fresh lease so B reaches an honest terminal state instead
    // of lingering in `repairing` (where the readiness watchdog could fail it).
    await createEngineVersionErrorLogs([
      {
        chatId,
        versionId,
        level: "warning",
        category: "server-verify:stale-base-skip",
        message:
          "Post-repair finalize skipped: files_json advanced (concurrent edit); re-verifying the current files instead of failing from stale repair.",
        meta: { serverOwned: true, staleBaseNoOp: true },
      },
    ]).catch(() => null);
    logRepairOutcome(
      chatId,
      versionId,
      "llm",
      false,
      loopResult.llmPasses,
      loopResult.remainingErrors,
      loopResult.earlyStopReason,
      verifyContext,
      fixerModel,
      loopResult.errorManifest,
    );
    return {
      reverifyCurrent: true,
      contextCasMiss: false,
      buildOriginated,
      integrationMigrationHoldApplied: false,
      ...loopSignals,
    };
  }

  if (finalizeAction === "fail_syntax_clean") {
    // Keep the cause honest: a wall-clock / fixer timeout is NOT an unresolved
    // gate, so don't blame the gate when the loop stopped on time budget
    // (Bugbot #318 — same branching as the manual repair route).
    const syntaxCleanSummary =
      loopResult.earlyStopReason === "time_budget_exceeded"
        ? `Server repair stopped after ${loopResult.llmPasses} attempt(s): time budget exceeded before the quality gate could be resolved (code is syntactically valid). Try again, or edit the file manually.`
        : `Server repair could not resolve the quality gate after ${loopResult.llmPasses} attempt(s): code is syntactically valid but typecheck/build still fails${loopResult.earlyStopReason ? ` (${loopResult.earlyStopReason})` : ""}. Try a smaller or more specific prompt, or edit the file manually.`;
    await failVersionVerification(versionId, syntaxCleanSummary, runId).catch(() => null);
    logRepairOutcome(
      chatId,
      versionId,
      "llm",
      false,
      loopResult.llmPasses,
      0,
      loopResult.earlyStopReason,
      verifyContext,
      fixerModel,
      loopResult.errorManifest,
      { remainingErrorsSource: "esbuild_syntax", syntaxCleanGateFailed: true },
    );
    return {
      reverifyCurrent: false,
      contextCasMiss: false,
      buildOriginated,
      integrationMigrationHoldApplied: false,
      ...loopSignals,
    };
  }

  const incompleteSummary =
    loopResult.earlyStopReason === "time_budget_exceeded"
      ? `Server repair stopped after ${loopResult.llmPasses} attempt(s): time budget exceeded with ${loopResult.remainingErrors} esbuild syntax error(s) remaining.`
      : `Server repair incomplete after ${loopResult.llmPasses} attempt(s): ${loopResult.remainingErrors} esbuild syntax error(s) remain${loopResult.earlyStopReason ? ` (${loopResult.earlyStopReason})` : ""}.`;
  await failVersionVerification(versionId, incompleteSummary, runId).catch(() => null);
  logRepairOutcome(
    chatId,
    versionId,
    "llm",
    false,
    loopResult.llmPasses,
    loopResult.remainingErrors,
    loopResult.earlyStopReason,
    verifyContext,
    fixerModel,
    loopResult.errorManifest,
    { remainingErrorsSource: "esbuild_syntax", syntaxCleanGateFailed: false },
  );
  return {
    reverifyCurrent: false,
    contextCasMiss: false,
    buildOriginated,
    integrationMigrationHoldApplied: false,
    ...loopSignals,
  };
}

function logRepairOutcome(
  chatId: string,
  versionId: string,
  method: "deterministic" | "llm",
  repaired: boolean,
  llmPasses: number,
  remainingErrors?: number,
  earlyStopReason?: ServerRepairEarlyStop | null,
  verifyContext?: {
    verifyLaneDurationMs: number;
    firstFailureCheck: string | null;
    jobStartedAt: string | null;
    jobFinishedAt: string | null;
  },
  fixerModelId?: string | null,
  errorManifest?: RepairErrorManifest | null,
  outcomeQualifier?: {
    remainingErrorsSource?: "esbuild_syntax" | "quality_gate";
    syntaxCleanGateFailed?: boolean;
  },
) {
  // The "remainingErrors" counter reflects esbuild parse errors, not the
  // quality-gate (tsc/build/eslint) outcome. The canonical taxonomy resolver
  // (Fas 0) surfaces the syntax-clean-but-gate-failed case explicitly so logs
  // don't read as "0 errors but somehow not promoted" (historic confusion).
  const { message } = resolveServerRepairOutcome({
    method,
    repaired,
    remainingErrors,
    syntaxCleanGateFailed: outcomeQualifier?.syntaxCleanGateFailed,
    earlyStopReason,
  });
  createEngineVersionErrorLogs([
    {
      chatId,
      versionId,
      level: repaired ? "info" : "warning",
      category: "server-repair",
      message,
      meta: {
        ...buildServerRepairOutcomeMeta({
          method,
          llmPasses,
          repaired,
          remainingErrors,
          remainingErrorsSource: outcomeQualifier?.remainingErrorsSource,
          syntaxCleanGateFailed: outcomeQualifier?.syntaxCleanGateFailed,
          earlyStopReason,
          verifyLaneDurationMs: verifyContext?.verifyLaneDurationMs ?? 0,
          firstFailureCheck: verifyContext?.firstFailureCheck ?? null,
          jobStartedAt: verifyContext?.jobStartedAt ?? null,
          jobFinishedAt: verifyContext?.jobFinishedAt ?? null,
          errorManifest: errorManifest ?? null,
        }),
        ...(fixerModelId ? { fixerModelId } : {}),
      },
    },
  ]).catch((err) => {
    console.warn("[server-verify] Failed to persist server-repair outcome log:", err);
  });
}

function buildRepairLogContextLines(params: {
  failedOutputs: ServerVerifyFailedOutput[];
  verifyLaneDurationMs: number;
  firstFailureCheck: string | null;
  jobStartedAt: string | null;
  jobFinishedAt: string | null;
  initialContent: string;
}): {
  errorManifest: RepairErrorManifest;
  contextLines: string[];
} {
  const baseLines = [
    ...buildServerVerifyRepairContextLines({
      failedOutputs: params.failedOutputs,
      verifyLaneDurationMs: params.verifyLaneDurationMs,
      firstFailureCheck: params.firstFailureCheck,
      jobStartedAt: params.jobStartedAt,
      jobFinishedAt: params.jobFinishedAt,
    }),
    ...buildRepairErrorContextLines(params.failedOutputs),
  ];
  const grouped = buildGroupedRepairErrorContext(params.failedOutputs, {
    projectContent: params.initialContent,
  });
  return {
    errorManifest: grouped.errorManifest,
    contextLines: [...grouped.contextLines, ...baseLines],
  };
}
