import { NextResponse, after } from "next/server";
import { z } from "zod";
import { withRateLimit } from "@/lib/rate-limit";
import {
  getLlmUsageContext,
  runWithLlmUsageContext,
  safeUsageOwnerId,
  setLlmUsageContext,
} from "@/lib/observability/llm-usage";
import { getEngineVersionForChatByIdForRequest, getRequestUserId } from "@/lib/tenant";
import { createEngineVersionErrorLogs } from "@/lib/db/services/version-errors";
import {
  admitOurCostRunForChat,
  markQualityGateOpenRepair,
  recordOurCostRunForChat,
  releaseOurCostRunForChat,
  restoreQualityGateOpenRepair,
  settleFailedOrder,
  settleRepairInterruptedByOurFault,
  type QualityGateStopVerdict,
} from "@/lib/db/services/generation-billing";
import { OUR_COST_GUARD_CODE, ourCostGuardMessage } from "@/lib/db/services/our-cost-guard";
import type { QualityGateOpenRepair } from "@/lib/db/services/quality-gate-order";
import {
  prepareRepairBilling,
  releaseRepairBooking,
  type RepairBooking,
} from "@/lib/api/engine/chats/repair-billing-preflight";
import { dbConfigured } from "@/lib/db/client";
import { FREE_GENERATION_ACCOUNT_PROMISE } from "@/lib/credits/pricing";
import { getVersionFilesSnapshot } from "@/lib/gen/version-manager";
import {
  markVersionRepairing,
  failVersionVerification,
  failVersionVerificationIfUnleased,
  resetVersionVerificationToPending,
  saveRepairedFiles,
  getChat,
  acquireVersionLease,
  releaseVersionLease,
  renewVersionLease,
  type WatchdogCasExpected,
} from "@/lib/db/chat-repository-pg";
import {
  buildExportableProject,
  chatUsesVerbatimRepo,
} from "@/lib/gen/export/build-exportable-project";
import {
  QUALITY_GATE_SETUP_HINT,
  QualityGateUnavailableError,
  maybeAnalyzeVisualQAForPassedExportable,
  shouldPromoteAfterRepair,
} from "@/lib/gen/verify/preview-quality-gate";
import { resolveSameSignalGateChecks } from "@/lib/gen/verify/quality-gate-checks";
import { qualityGateRefusedCode, toolingInstallFailureKind } from "@/lib/gen/verify/gate-code-refusal";
import { RepairLedger } from "@/lib/gen/autofix/llm-repair-gate";
import { parseCodeProject } from "@/lib/gen/parser";
import type { CodeFile } from "@/lib/gen/parser";
import { collectBuiltTier3SdkModules } from "@/lib/integrations/tier3-sdk-deny";
import { readRecurringPatternsForChat } from "@/lib/logging/recurring-patterns-reader";
import { devLogAppend } from "@/lib/logging/dev-log";
import { emit as emitBusEvent } from "@/lib/logging/event-bus";
import { resolvePhaseThinking } from "@/lib/models/phase-routing";
import { resolveRepairTierPlan } from "@/lib/models/repair-tier";
import {
  LLM_FIXER_RETRY_TIMEOUT_MS,
  LLM_FIXER_TIMEOUT_MS,
  MANUAL_REPAIR_ROUTE_MAX_LLM_PASSES,
  REPAIR_LOOP_BUDGET_MS,
} from "@/lib/gen/defaults";
import {
  fullProjectProtectedDroppedPaths,
  missingProtectedPathsPersistBlock,
  partitionGeneratedFilesForProtectedPaths,
  reinjectProtectedPathsFromFallback,
} from "@/lib/gen/scaffolds/protected-paths";
import {
  buildGroupedRepairErrorContext,
  buildRepairErrorContextLines,
  runRepairLoop,
} from "@/lib/gen/verify/repair-loop";
import {
  buildServerRepairOutcomeMeta,
  buildServerVerifyQualityGateMeta,
  buildServerVerifyRepairContextLines,
  collectLintAdvisories,
  compactVisualQAForQualityGateLog,
  resolveServerRepairOutcome,
  type ServerRepairEarlyStop,
} from "@/lib/gen/verify/server-verify-log-meta";
import { triggerServerVerification } from "@/lib/gen/verify/server-verify";

export const runtime = "nodejs";
export const maxDuration = 950;

// The debug client forwards verify-lane output verbatim. Match
// preview-host/guest/lib/process.js so valid build failures remain repairable.
const MAX_REPAIR_OUTPUT_CHARS = 256_000;
const MAX_REPAIR_DETAIL_CHARS = 4_000;
const MAX_REPAIR_ERROR_LINES = 12;

const qualityGateFailureSchema = z.object({
  check: z.enum(["typecheck", "build", "lint"]),
  exitCode: z.number().int(),
  output: z.string().max(MAX_REPAIR_OUTPUT_CHARS),
  errorCount: z.number().int().nonnegative().optional(),
  durationMs: z.number().nonnegative().nullable().optional(),
});

const repairContextSchema = z.object({
  qualityGate: z.array(qualityGateFailureSchema).max(3).optional(),
  qualityGateMeta: z
    .object({
      verifyLaneDurationMs: z.number().nonnegative().nullable().optional(),
      firstFailureCheck: z.enum(["typecheck", "build", "lint"]).nullable().optional(),
      jobStartedAt: z.string().max(64).nullable().optional(),
      jobFinishedAt: z.string().max(64).nullable().optional(),
    })
    .optional(),
  visualQA: z
    .array(z.object({
      check: z.string().max(100),
      score: z.number().min(0).max(100),
      detail: z.string().max(MAX_REPAIR_DETAIL_CHARS),
    }))
    .max(6)
    .optional(),
  previousVersionErrors: z
    .array(z.string().max(MAX_REPAIR_DETAIL_CHARS))
    .max(MAX_REPAIR_ERROR_LINES)
    .optional(),
  currentVersionErrors: z
    .array(z.string().max(MAX_REPAIR_DETAIL_CHARS))
    .max(MAX_REPAIR_ERROR_LINES)
    .optional(),
  scaffoldRetry: z
    .object({
      labels: z.array(z.string().max(200)).max(20).optional(),
      currentScaffoldId: z.string().max(200).optional(),
      currentScaffoldLabel: z.string().max(200).optional(),
      suggestedScaffoldId: z.string().max(200).optional(),
      suggestedScaffoldLabel: z.string().max(200).optional(),
      reason: z.string().max(MAX_REPAIR_DETAIL_CHARS),
    })
    .nullable()
    .optional(),
});

const requestSchema = z.object({
  versionId: z.string().min(1).max(200),
  repairContext: repairContextSchema,
  /**
   * Ägarbeslut 2026-12-12: the caller agreed to pay for a repair past the
   * free ones on a waived version. Without it such a repair is refused first.
   */
  acceptPaidRepair: z.boolean().optional(),
});

function filesToCodeProject(files: CodeFile[]): string {
  return files
    .map((f) => {
      const lang = f.language || "tsx";
      return `\`\`\`${lang} file="${f.path}"\n${f.content}\n\`\`\``;
    })
    .join("\n\n");
}

function codeProjectToFiles(content: string): CodeFile[] {
  return parseCodeProject(content).files;
}

/**
 * SM-195 (the owner's decision 2026-12-14): a request whose repair context
 * names no error, no failed check, no error line and no visual finding (the
 * gate's timing in `qualityGateMeta` and `scaffoldRetry` name none). On a
 * `repair_available` version such a call has nothing to repair; it would only
 * run the gate on the files the saved repair replaces.
 */
function repairContextNamesNoError(context: z.infer<typeof repairContextSchema>): boolean {
  const hasLine = (lines: string[] | undefined) => lines?.some((line) => line.trim()) ?? false;
  return !context.qualityGate?.length && !context.visualQA?.length &&
    !hasLine(context.currentVersionErrors) && !hasLine(context.previousVersionErrors);
}

/**
 * SM-195: an empty call on a version with a saved repair awaiting acceptance
 * answers 409 and leaves the version, its order and every count as they were.
 */
function repairAwaitingAcceptanceResponse() {
  return NextResponse.json(
    {
      success: false,
      error:
        "Versionen har en sparad reparation som väntar på att accepteras. Acceptera den, eller skicka felet som ska repareras.",
      code: "repair_awaiting_acceptance",
      retryable: false,
    },
    { status: 409 },
  );
}

function normalizeRepairContextLines(lines: string[] | undefined, label: string): string[] {
  if (!Array.isArray(lines) || lines.length === 0) return [];
  return lines
    .map((line) => (typeof line === "string" ? line.trim() : ""))
    .filter(Boolean)
    .slice(0, 12)
    .map((line) => `[${label}] ${line}`);
}

export async function POST(req: Request, ctx: { params: Promise<{ chatId: string }> }) {
  // Manuell repair är en egen request — utan ett eget scope skulle RepairGate:s
  // tokenrader sakna ägare (chatten sätts så snart params är lästa).
  return withRateLimit(req, "engine:repair", () =>
    runWithLlmUsageContext({}, () => handlePOST(req, ctx)),
  );
}

async function handlePOST(req: Request, ctx: { params: Promise<{ chatId: string }> }) {
  // #284 follow-up (wall-clock graceful stop): bound the repair loop to this
  // route's static maxDuration, measured from request entry, so a slow multi-
  // pass repair stops and releases its lease before the platform hard-kills the
  // route mid-pass / mid-DB-write.
  const repairDeadlineEpochMs = Date.now() + REPAIR_LOOP_BUDGET_MS;
  let internalVersionId: string | null = null;
  let resolvedChatId: string | null = null;
  // #260 Codex P2 / Bugbot (no fail of B from a stale repair on crash): the exact
  // files_json this run is based on, hoisted so the catch can re-check staleness
  // even when the throw preceded the promotion/no-context/post-loop recheck.
  let baseFilesJsonForRecovery: string | null = null;
  let leaseRunId: string | undefined;
  let ownershipLost = false;
  // #260 Codex P2 (repair-vs-edit finalize): set when saveRepairedFiles no-ops
  // because a concurrent user edit advanced files_json past the repaired-from
  // snapshot. Used to skip failing the (newer) version below.
  let staleBaseNoOp = false;
  const missingProtectedGate: {
    block: NonNullable<ReturnType<typeof missingProtectedPathsPersistBlock>> | null;
  } = { block: null };
  // #260 Codex P2 (route re-verify build-gate): hoisted to the finally scope so
  // the after() re-verify of the user's current files (B) keeps `build` in its
  // gate when the abandoned manual repair was build/preview-start originated.
  // Set once `repairContext` is known below.
  let reverifyForceBuildCheck = false;
  // Set only from the post-lease `getVersionFilesSnapshot` row (same read as
  // `baseFilesJson`). Never from the pre-lease tenant read — an edit in that
  // window advances `files_revision` and would CAS-miss or bind the wrong rev.
  let repairCasExpected: WatchdogCasExpected | null = null;
  // Ägarbeslut 2026-12-12: a repair booked on a waived version, and the
  // notice for a paid repair past the free ones, which runs and is charged as
  // an ordinary repair. A free booking goes back when the repair delivered
  // nothing: it never started (another job holds the version, the lease could
  // not be read, the version has no files), there was nothing to repair
  // (no context), or it ended in our own failure. A paid booking goes back
  // only when the credit gate refused it or the run ended in our own failure
  // (the fixer's provider, a gate that refused only on our install tooling,
  // an unreachable verify lane or a crash before any verdict and before a
  // saved repair: P2 on the final review of #2246, F1 on #2254); otherwise it
  // is charged like any ordinary repair.
  let bookedRepair: RepairBooking | null = null;
  let repairCapNotice: string | null = null;
  const repairResult = (body: Record<string, unknown>) =>
    NextResponse.json(repairCapNotice ? { ...body, notice: repairCapNotice } : body);
  const releaseBookedRepair = async (options: { includePaid?: boolean } = {}) => {
    const booked = bookedRepair;
    if (!booked || !internalVersionId || (booked.paid && !options.includePaid)) return;
    bookedRepair = null;
    await releaseRepairBooking(internalVersionId, booked, options);
  };
  // Fail a version after an unsuccessful repair, recovering from lease loss.
  // The lease-conditioned write no-ops if this run lost ownership (expired lease
  // or a takeover), which would otherwise strand the row in `repairing` — the
  // readiness watchdog covers that too, but recover inline so the HTTP response
  // is accurate. Returns true when THIS run still owned the write; false when
  // ownership was lost (then only the unleased watchdog may finalize it, and a
  // genuine takeover keeps its own state).
  // F07: the version this route failed for good gets the run's verdict; only
  // an open order is stopped (an order is open when it was never approved,
  // edited by the customer or stopped before). Never throws.
  //
  // N1 on #2230: the route runs on the caller's own request and context, so
  // it never gives `our_fault`. The caller can bring about an empty context or
  // a long run (a large context makes every fixer pass slower); a crash before
  // any verdict and before a saved repair is ours since P2 on the final review
  // of #2246 (the catch below, F1 on #2254).
  // The route gives `rejected` only when its own checks
  // refused the code in this run (the post-repair gate failed a check, a
  // protected file is missing, or the server's syntax check found errors);
  // otherwise no verdict, and the order stays open and is charged as before.
  // The account is the chat's (settlement resolves it from the chat's project),
  // never the caller's id: the refund goes to the account that paid.
  let routeGateRefused = false;
  // M1 on #2246: the gate refused only because the install failed on our own
  // tooling (`toolingInstallFailureKind`), never on the code.
  let routeGateOurTooling = false;
  // SM-195: the version was already failed before this call (read under the
  // lease, before the row is marked repairing). A run without repair context
  // gives its refusal as a verdict only then (the no-context exit below).
  let versionFailedBeforeRepair = false;
  const routeVerdict = (syntaxErrorsRemain = false): QualityGateStopVerdict | null =>
    routeGateRefused || missingProtectedGate.block || syntaxErrorsRemain ? "rejected" : null;
  // F07 step 2 (R2): this request's key when it runs as a paid repair (the
  // credit gate let it in). A paid repair is its own order (point C): when
  // the verdict can no longer stop the version's order, it stops this
  // request, which then costs 0 (point A). A free repair has nothing to give back.
  let paidRepairClaimKey: string | null = null;
  // SM-198: this request marked itself the version's open repair, replacing
  // `previous`. When it saved nothing, the place goes back below (the finally),
  // so the repair whose code is still on the version stays the one a later
  // verdict stops.
  let openRepairMark: { claimKey: string; previous: QualityGateOpenRepair | null } | null = null;
  let repairSaved = false;
  const settleFailedVersion = async (versionId: string, verdict: QualityGateStopVerdict | null) => {
    if (!resolvedChatId || !verdict) return;
    await settleFailedOrder({
      chatId: resolvedChatId,
      versionId,
      verdict,
      source: "repair_route",
      ...(paidRepairClaimKey && { repairRequest: { claimKey: paidRepairClaimKey, ordinaryPaid: true } }),
    });
  };
  // Point 4 and M1 of the review of #2246: a run that ended in our fault (the
  // fixer's provider, a gate that refused only on our install tooling, and
  // since P2 on the final review an unreachable verify lane or a crash). A
  // paid request is stopped as `our_fault` (SM-180's rule), a booking goes
  // back, also a paid one, and the version gets no `rejected` verdict. Once
  // per run (G10). P1 on the final review: the stop comes first, as in the
  // deploy repair. On a waived version the stop reads the request's key in the
  // paid bookings (`writeQualityGateRepairStop`), which the release removes,
  // so a release first would leave no `our_fault` stop.
  // PR E (the owner's decision 2026-12-14, replacing F2 on #2254): every run
  // that ended in our fault counts once in the internal guard on our cost
  // (`our-cost-guard.ts`), never in the customer's caps. A run the guard
  // refused before its fixer is settled the same way but not counted.
  let ourFaultSettled = false;
  // The run's key in the guard: the request's usage claim key (set below).
  let ourCostRunKey: string | null = null;
  // The guard reserved this run before its fixer (`beforeFixer` below); a run
  // that then does not end in our fault gives the place back (the finally).
  let ourCostReserved = false;
  const settleOurFaultRun = async (versionId: string, source: string, options: { countInGuard?: false } = {}) => {
    if (ourFaultSettled) return;
    ourFaultSettled = true;
    if (resolvedChatId && paidRepairClaimKey && dbConfigured) {
      await settleRepairInterruptedByOurFault({
        chatId: resolvedChatId,
        versionId,
        repairRequest: { claimKey: paidRepairClaimKey, ordinaryPaid: true },
        source,
      });
    }
    await releaseBookedRepair({ includePaid: true });
    if (resolvedChatId && dbConfigured && options.countInGuard !== false) {
      await recordOurCostRunForChat({
        chatId: resolvedChatId,
        versionId,
        runKey: ourCostRunKey ?? `repair-route:${versionId}:${crypto.randomUUID()}`,
        reason: source,
      });
    }
  };
  const ourToolingRefusal = (syntaxErrorsRemain = false) =>
    routeGateOurTooling && routeVerdict(syntaxErrorsRemain) === null;
  const failAfterRepair = async (
    versionId: string,
    summary: string,
    verdict: QualityGateStopVerdict | null,
  ): Promise<boolean> => {
    const owned = await failVersionVerification(versionId, summary, leaseRunId).catch((err) => {
      console.warn("[repair] Failed to mark version failed after repair:", err);
      return null;
    });
    if (owned) {
      await settleFailedVersion(versionId, verdict);
      return true;
    }
    // L5: bind the unleased fallback to the post-lease snapshot this repair
    // actually worked on. Do NOT re-read the row at fail time (A1 / #1251:
    // that would CAS against a concurrent promote/edit and clobber it).
    if (repairCasExpected) {
      const unleased = await failVersionVerificationIfUnleased(versionId, summary, repairCasExpected).catch(
        (err) => {
          console.warn("[repair] Unleased fail fallback errored:", err);
          return null;
        },
      );
      if (unleased?.applied) await settleFailedVersion(versionId, verdict);
    }
    return false;
  };
  try {
    const { chatId } = await ctx.params;
    resolvedChatId = chatId;
    const body = await req.json().catch(() => ({}));
    const validation = requestSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(
        { error: "Validation failed", details: validation.error.issues },
        { status: 400 },
      );
    }

    const { versionId, repairContext, acceptPaidRepair } = validation.data;
    const usageOwnerId = await safeUsageOwnerId(() => getRequestUserId(req));
    setLlmUsageContext({
      chatId,
      versionId,
      userId: usageOwnerId,
    });
    if (!usageOwnerId || usageOwnerId.startsWith("guest:")) {
      return NextResponse.json(
        {
          success: false,
          error:
            `Skapa ett konto eller logga in för att fortsätta bygga. ${FREE_GENERATION_ACCOUNT_PROMISE}`,
          requiresAuth: true,
        },
        { status: 401 },
      );
    }

    // #260 Codex P2 (route re-verify build-gate): compute the build-origin signal
    // once here, at a scope visible to the finally-block after() re-verify. A
    // build/preview-start repair must keep `build` both in its own post-repair
    // gate AND in the re-verify of the user's current files (B) — degrading to
    // the typecheck-only lane would false-green a still-broken build.
    reverifyForceBuildCheck =
      repairContext.qualityGateMeta?.firstFailureCheck === "build" ||
      (repairContext.qualityGate?.some((failure) => failure.check === "build") ?? false);

    const scopedVersion = await getEngineVersionForChatByIdForRequest(req, chatId, versionId);
    if (!scopedVersion) {
      return NextResponse.json({ error: "Version not found for chat" }, { status: 404 });
    }

    // SM-195 (the owner's decision 2026-12-14): an empty call on a version
    // with a saved repair is refused before the billing preflight, the lease
    // and any write: no booking, no claim key, no verdict, no count. The
    // same refusal is read again under the lease (below).
    const emptyRepairRequest = repairContextNamesNoError(repairContext);
    if (emptyRepairRequest && scopedVersion.version.verification_state === "repair_available") {
      return repairAwaitingAcceptanceResponse();
    }

    internalVersionId = scopedVersion.version.id;

    // A current generation gets its completion marker from successful
    // finalize. Historical/imported rows predate that contract and can be
    // markerless, but a manual RepairGate may still spend LLM tokens. The
    // shared preflight (also the deploy repair's, SM-199) creates an explicitly
    // non-free post-processing marker before taking the lease or calling the
    // fixer, and uses the existing fixed refine price only as an eligibility
    // preflight. Dynamic usage settlement remains the only debit.
    const requestClaimKey = getLlmUsageContext().claimKey;
    ourCostRunKey = requestClaimKey ?? `repair-route:${internalVersionId}:${crypto.randomUUID()}`;
    const preflight = await prepareRepairBilling(req, {
      chatId,
      versionId: internalVersionId,
      chat: scopedVersion.chat,
      claimKey: requestClaimKey,
      acceptPaidRepair: acceptPaidRepair === true,
      verificationState: scopedVersion.version.verification_state,
    });
    if (!preflight.ok) return preflight.response;
    bookedRepair = preflight.booking;
    repairCapNotice = preflight.notice;
    paidRepairClaimKey = preflight.paidClaimKey;

    if (dbConfigured) {
      // Distributed lease (Plan C / P1 + Codex P2): acquire the per-version
      // lease BEFORE reading the version files, so the repair always operates on
      // the snapshot the lease protects — never a stale pre-lease read that a
      // concurrent job could overwrite. 409 if another job owns it. Fail-closed:
      // a thrown acquire (DB error / missing table) must not continue unlocked —
      // `runId === undefined` would drop lease scoping on every mutation.
      try {
        const lease = await acquireVersionLease(internalVersionId, "manual_repair");
        if (!lease) {
          await releaseBookedRepair();
          return NextResponse.json(
            {
              error:
                "Version is busy (another verify/repair job holds the lock). Try again shortly.",
              code: "version_busy",
            },
            { status: 409 },
          );
        }
        leaseRunId = lease.runId;
      } catch (err) {
        console.warn("[repair] Lease acquire failed; failing closed (retryable):", err);
        await releaseBookedRepair();
        return NextResponse.json(
          {
            success: false,
            error: "Version lease unavailable (database error). Try again shortly.",
            code: "lease_unavailable",
            retryable: true,
          },
          { status: 503, headers: { "Retry-After": "3" } },
        );
      }
    }

    const snapshot = await getVersionFilesSnapshot(internalVersionId);
    if (!snapshot || snapshot.files.length === 0) {
      await releaseBookedRepair();
      return NextResponse.json({ error: "No files found for version" }, { status: 404 });
    }
    // SM-195: a repair saved after the read above. Nothing has run or been
    // marked yet, so any booking goes back, also a paid one; the finally only
    // releases the lease.
    if (emptyRepairRequest && snapshot.verificationState === "repair_available") {
      await releaseBookedRepair({ includePaid: true });
      return repairAwaitingAcceptanceResponse();
    }
    const codeFiles = snapshot.files;
    versionFailedBeforeRepair = snapshot.verificationState === "failed";
    // #260 / P2 #5: the exact files_json this repair is based on. saveRepairedFiles
    // binds its write to it so a concurrent user edit is never clobbered.
    const baseFilesJson = snapshot.filesJson;
    baseFilesJsonForRecovery = baseFilesJson;
    // Same post-lease row as the files this repair works on. Fail-fallback
    // targets `repairing` (the state this lease writes next) + that revision.
    // Snapshot `verificationState` is the pre-mark value and must not be used:
    // after `markVersionRepairing` a CAS against `failed`/`repair_available`
    // would miss and leave the row spinning.
    repairCasExpected = {
      verificationState: "repairing",
      filesRevision: snapshot.filesRevision ?? null,
    };

    if (dbConfigured) {
      await markVersionRepairing(internalVersionId, undefined, leaseRunId).catch((err) => {
        console.warn("[repair] Failed to mark version repairing:", err);
      });
      // SM-198: from here this request's result replaces the version's, so a
      // verdict that names no request (the watchdog after a hard kill, a later
      // deploy repair aborting this hung row) stops it when it was paid.
      if (requestClaimKey) {
        const marked = await markQualityGateOpenRepair({
          chatId,
          versionId: internalVersionId,
          repairRequest: { claimKey: requestClaimKey, ...(paidRepairClaimKey && { ordinaryPaid: true }) },
        }).catch((err) => {
          console.warn("[repair] Failed to mark the open repair:", err);
          return null;
        });
        if (marked) openRepairMark = { claimKey: requestClaimKey, previous: marked.previous };
      }
    }

    // Imported repos (v0-templates / ZIP imports) are repaired/gated verbatim
    // — never a scaffold-merged variant with force-pinned baseline deps.
    const verbatimRepo = await chatUsesVerbatimRepo(chatId);
    const exportable = await buildExportableProject(codeFiles, { verbatimRepo });
    const initialContent = filesToCodeProject(exportable);
    const gateFailures = repairContext.qualityGate ?? [];
    const currentVersionErrors = normalizeRepairContextLines(
      repairContext.currentVersionErrors,
      "persisted-current",
    );
    const previousVersionErrors = normalizeRepairContextLines(
      repairContext.previousVersionErrors,
      "persisted-previous",
    );
    const visualQaLines = Array.isArray(repairContext.visualQA)
      ? repairContext.visualQA
          .slice(0, 6)
          .map((entry) => `[visual-qa] ${entry.check} (${entry.score}/100): ${entry.detail}`)
      : [];
    const hadQualityGateFailures = gateFailures.length > 0;
    const currentVersionId = internalVersionId ?? scopedVersion.version.id;
    // F2/F3 policy for this version. Drives BOTH the deterministic
    // import-repair pre-pass (tier-3 backend SDK imports only (re)introduced in
    // F3) AND the post-repair gate lane (#291 Codex P1): an F3 repair is always
    // re-gated on the full integrations lane so a preserved/re-added backend SDK
    // import cannot be promoted after tsc-only.
    const stage =
      scopedVersion.version.lifecycle_stage === "integrations" ? "integrations" : "design";

    async function promoteIfPostRepairGatePasses(params: {
      projectContent: string;
      method: "deterministic" | "llm";
      /**
       * Absolute deadline (ms) from the repair loop's budget-aware final gate by
       * which the post-repair preview-host verify must have aborted. Bounds the
       * verify so a late one aborts before this route's `maxDuration` and the
       * lease is always released (Codex P1 #286). Undefined for the early
       * deterministic gate.
       */
      verifyDeadlineEpochMs?: number;
    }): Promise<{ ok: boolean; newVersionId: string | null }> {
      const { projectContent, method, verifyDeadlineEpochMs } = params;
      const promoteReason =
        method === "deterministic"
          ? "Server repair passed quality gate (deterministic). Awaiting acceptance."
          : "Server repair passed quality gate (LLM). Awaiting acceptance.";
      if (missingProtectedGate.block) {
        return { ok: false, newVersionId: null };
      }
      const rawRepairedFiles = codeProjectToFiles(projectContent);
      // Block the manual-repair bypass of SCAFFOLD_PROTECTED_PATHS:
      // mirrors the server-verify guard. `codeFiles` here is the
      // pre-repair persisted version fetched at the top of handlePOST,
      // so it carries the canonical scaffold/previous content for any
      // protected path the LLM regenerated.
      const protectedPartition = partitionGeneratedFilesForProtectedPaths(rawRepairedFiles);
      const reinjection = reinjectProtectedPathsFromFallback({
        kept: protectedPartition.kept,
        droppedPaths: fullProjectProtectedDroppedPaths(
          rawRepairedFiles,
          protectedPartition.dropped,
        ),
        // codeFiles is narrowed by the early-return null check at the top
        // of handlePOST, but TypeScript loses that narrowing across this
        // async closure boundary; cast back to the verified shape.
        fallbackFiles: codeFiles as CodeFile[],
      });
      const repairedFiles = reinjection.files;
      if (
        protectedPartition.dropped.length > 0 ||
        reinjection.reinjected.length > 0 ||
        reinjection.stillMissing.length > 0
      ) {
        const droppedPaths = protectedPartition.dropped.map((f) => f.path);
        console.warn(
          "[repair] Scaffold-protected paths emitted by repair LLM — dropped from saveRepairedFiles input",
          {
            chatId,
            versionId: currentVersionId,
            droppedPaths,
            reinjected: reinjection.reinjected,
            stillMissing: reinjection.stillMissing,
            branch: "manual-repair",
            method,
          },
        );
        devLogAppend("in-progress", {
          type: "scaffold-protected-overwrite-blocked",
          chatId,
          versionId: currentVersionId,
          branch: "manual-repair",
          method,
          droppedPaths,
          reinjected: reinjection.reinjected,
          stillMissing: reinjection.stillMissing,
        });
      }
      const persistBlock = missingProtectedPathsPersistBlock(reinjection.stillMissing, {
        verbatimRepo,
      });
      if (persistBlock) {
        missingProtectedGate.block = persistBlock;
        if (dbConfigured) {
          await createEngineVersionErrorLogs([
            {
              chatId,
              versionId: currentVersionId,
              level: "warning" as const,
              category: "server-repair",
              message: persistBlock.failSummary,
              meta: {
                stillMissing: persistBlock.stillMissing,
                method,
                promoted: false,
                serverOwned: false,
              },
            },
          ]).catch((err) => {
            console.warn("[repair] Failed to log stillMissing protected-path block:", err);
          });
        }
        return { ok: false, newVersionId: null };
      }
      // Codex P2 (renew before the post-repair gate): shouldPromoteAfterRepair
      // runs a preview-host verify that can take up to ~390s (verify timeout,
      // kept 30s under the route budget). Renew here so a slow gate cannot
      // expire the lease before the renew-before-save below.
      if (leaseRunId) await renewVersionLease(currentVersionId, leaseRunId).catch(() => {});
      const exportable = await buildExportableProject(repairedFiles, { verbatimRepo });
      // Fas 3 same-signal-kontrakt: the post-repair gate re-runs every check
      // that originally failed (union with the base lane) — a repair is only
      // "repaired" when the SAME signal passes again. Build-origin escalation
      // (#260, hoisted `reverifyForceBuildCheck`) and the F3 integrations lane
      // (#291) are preserved inside the resolver.
      const decision = await shouldPromoteAfterRepair({
        chatId,
        versionId: currentVersionId,
        exportable,
        hadQualityGateFailures,
        checks: resolveSameSignalGateChecks({
          originFailedChecks: gateFailures.map((failure) => failure.check),
          buildOriginated: reverifyForceBuildCheck,
          stage,
        }),
        verifyDeadlineEpochMs,
      });
      // N1: a refusal is a check the gate ran and saw fail (`results` is null
      // when the gate could not run, which is no refusal). Point D (fynd D1 on
      // #2230): only a failure of the code refuses it. A tooling or
      // configuration failure (`repairable: false`, which the chain and
      // `/quality-gate` count as our fault) and an advisory finding give no
      // verdict here, so they never count toward the customer's build block.
      // Neither does an install that failed on our timeout, network, memory,
      // a kill or no output (N1 on #2246); M1 on #2246: such a refusal is
      // our fault, settled below like the fixer's provider fault.
      if (!decision.promote && qualityGateRefusedCode(decision.results)) routeGateRefused = true;
      else if (!decision.promote && decision.results?.some((result) => toolingInstallFailureKind(result) !== null)) {
        routeGateOurTooling = true;
      }
      const visualQA = maybeAnalyzeVisualQAForPassedExportable({
        exportable,
        results: decision.results,
        onError: (vqaErr) => {
          console.warn("[repair] Post-repair visual QA error (non-fatal):", vqaErr);
        },
      });
      const visualQAMeta = visualQA ? compactVisualQAForQualityGateLog(visualQA) : undefined;
      let promoted = false;
      let newVersionId: string | null = null;
      if (decision.promote && dbConfigured) {
        const filesJson = JSON.stringify(repairedFiles);
        // Renew right before the write: a long repair loop may have run past
        // the TTL. Renew re-extends while we still own it; if another run took
        // over, the lease-conditioned write in saveRepairedFiles no-ops.
        if (leaseRunId) await renewVersionLease(currentVersionId, leaseRunId).catch(() => {});
        const saveResult = await saveRepairedFiles(
          currentVersionId,
          filesJson,
          promoteReason,
          leaseRunId,
          baseFilesJson,
        ).catch((err) => {
          console.warn("[repair] Failed to save repaired version files:", err);
          return { status: "failed" as const };
        });
        if (saveResult.status === "saved") {
          promoted = true;
          repairSaved = true;
          newVersionId = saveResult.version.id;
        } else if (saveResult.status === "stale_base") {
          // #260 Codex P2: a concurrent user edit advanced files_json past the
          // snapshot this repair was based on. The write no-op'd by design — do
          // not fail the (newer) version below.
          staleBaseNoOp = true;
        }
      }
      const postRepairLintAdvisories = collectLintAdvisories(decision.results);
      const lintAdvisoryPromoted = promoted && postRepairLintAdvisories.length > 0;
      if (lintAdvisoryPromoted) {
        try {
          emitBusEvent({
            t: "version.degraded",
            versionId: currentVersionId,
            chatId,
            kind: "lint_advisory",
            message: "Manuell post-repair ReleaseGate godkändes med ESLint-varningar (advisory).",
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
      if (dbConfigured) {
        await createEngineVersionErrorLogs([
          {
            chatId,
            versionId: currentVersionId,
            level: promoted
              ? lintAdvisoryPromoted
                ? ("warning" as const)
                : ("info" as const)
              : ("warning" as const),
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
              serverOwned: false,
              visualQA: visualQAMeta,
              errorManifest: groupedGateContext.errorManifest,
            }),
          },
        ]).catch((err) => {
          console.warn("[repair] Failed to log post-repair quality gate:", err);
        });
      }
      return { ok: promoted, newVersionId };
    }

    const normalizedFailures = gateFailures.map((failure) => ({
      check: failure.check,
      exitCode: failure.exitCode,
      output: failure.output,
      durationMs: failure.durationMs ?? null,
    }));
    const groupedGateContext = buildGroupedRepairErrorContext(normalizedFailures, {
      projectContent: initialContent,
    });
    const gateErrorLines = [
      ...buildServerVerifyRepairContextLines({
        failedOutputs: normalizedFailures,
        verifyLaneDurationMs: repairContext.qualityGateMeta?.verifyLaneDurationMs ?? 0,
        firstFailureCheck: repairContext.qualityGateMeta?.firstFailureCheck ?? null,
        jobStartedAt: repairContext.qualityGateMeta?.jobStartedAt ?? null,
        jobFinishedAt: repairContext.qualityGateMeta?.jobFinishedAt ?? null,
      }),
      ...groupedGateContext.contextLines,
      ...buildRepairErrorContextLines(normalizedFailures),
      ...currentVersionErrors,
      ...previousVersionErrors,
      ...visualQaLines,
    ];
    let llmPasses = 0;
    const originatingChat = await getChat(chatId).catch(() => null);
    const { fixerTier, fixerModel } = resolveRepairTierPlan(originatingChat);
    const fixerThinking = resolvePhaseThinking(fixerTier, "fixer");

    const loopResult = await runRepairLoop<{ newVersionId: string | null }>({
      initialContent,
      chatId,
      // F2/F3 gate for the deterministic import-repair pre-pass: tier-3 backend
      // SDK imports (stripe/Clerk-server) are only (re)introduced in F3.
      stage,
      // A repair of a Design follow-up keeps the integrations the saved
      // version already imports (same exemption as finalize).
      builtSdkModules: collectBuiltTier3SdkModules(codeFiles),
      verbatimRepo,
      failedOutputs: normalizedFailures,
      contextLines: gateErrorLines,
      maxLlmPasses: MANUAL_REPAIR_ROUTE_MAX_LLM_PASSES,
      llmTimeoutMs: LLM_FIXER_TIMEOUT_MS,
      llmRetryTimeoutMs: LLM_FIXER_RETRY_TIMEOUT_MS,
      repairDeadlineEpochMs,
      fixerModel,
      fixerThinking: fixerThinking.thinking,
      fixerReasoningEffort: fixerThinking.reasoningEffort,
      fixerReasoningMode: fixerThinking.reasoningMode,
      recurringPatterns: readRecurringPatternsForChat(chatId),
      // Fas 3 (RepairGate): the manual route is a separate HTTP invocation, so
      // it gets a fresh per-run ledger (no in-memory finalize ledger to reuse)
      // — dedupe still protects identical retries within this run's passes.
      repairLedger: new RepairLedger(),
      repairScopeId: `${currentVersionId}:manual-repair`,
      // Fas 3 (base-aware tidig abort): stop LLM passes as soon as a
      // concurrent edit advances files_json past this repair's base — the
      // base-bound save would no-op (`stale_base`) after the work anyway.
      shouldAbortSuperseded: async () => {
        if (staleBaseNoOp) return true;
        const current = await getVersionFilesSnapshot(currentVersionId).catch(() => null);
        if (current && current.filesJson !== baseFilesJson) {
          staleBaseNoOp = true;
          return true;
        }
        return false;
      },
      onBeforePass: async () => {
        if (leaseRunId) await renewVersionLease(currentVersionId, leaseRunId).catch(() => {});
      },
      onNoContext: async () => {
        if (!dbConfigured) return;
        // #260 Codex P2: the promotion attempt already no-op'd on stale_base (a
        // concurrent user edit advanced files_json), so do NOT fail the version
        // here — that would finalize the user's newer edit B as failed from a
        // stale repair. The finally-block re-verify settles B on a fresh lease.
        if (staleBaseNoOp) return;
        // #260 Codex P2 (stale-base before fail): defensive re-read — a no-context
        // fail must also not finalize a changed B. The promotion attempt may not
        // have run (hence no stale_base save signal), yet files_json could have
        // advanced. Re-check and skip the fail when it did.
        const currentSnapshot = await getVersionFilesSnapshot(currentVersionId).catch(() => null);
        if (currentSnapshot && currentSnapshot.filesJson !== baseFilesJson) {
          staleBaseNoOp = true;
          return;
        }
        const failedNoContext = await failVersionVerification(
          currentVersionId,
          "Repair attempted but no actionable error context available.",
          leaseRunId,
        ).catch((err) => {
          console.warn("[repair] Failed to mark version failed (no context):", err);
          return null;
        });
        // F07 (N1 on #2230): the caller chose the context, so this is never
        // our fault. `rejected` when the route's gate failed the code, else no
        // verdict (the gate could not run, or it passed and the save failed).
        // M1 on #2246: a gate that refused only on our install tooling is ours.
        // SM-195: without repair context nothing was repaired, so a refusal
        // stops the order only on a version that was already failed before
        // this call; a `pending` version gets no verdict (its order stays
        // open and is charged as before). An empty call on a `repair_available`
        // version never gets here: it is refused with 409 above.
        if (failedNoContext && ourToolingRefusal()) {
          await settleOurFaultRun(currentVersionId, "repair_route_our_tooling");
        } else if (failedNoContext) {
          await settleFailedVersion(currentVersionId, versionFailedBeforeRepair ? routeVerdict() : null);
        }
        // NB: `loopResult` is in TDZ here — this callback fires from inside
        // the awaited `runRepairLoop(...)` call below, so the outer
        // `const loopResult = ...` binding is not yet assigned. Use the
        // pre-computed gate manifest instead (the no-context branch by
        // definition has no incremental loop output to surface).
        await createEngineVersionErrorLogs([
          {
            chatId,
            versionId: currentVersionId,
            level: "warning" as const,
            category: "server-repair",
            message: "Repair attempted without actionable error context.",
            meta: {
              repaired: false,
              remainingErrors: 0,
              qualityGateFailureCount: gateFailures.length,
              serverOwned: false,
              errorManifest: groupedGateContext.errorManifest,
            },
          },
        ]).catch((err) => {
          console.warn("[repair] Failed to log no-context repair outcome:", err);
        });
      },
      // PR E (`SM-223`, the owner's decision 2026-12-14): when the check
      // before the fixer refused only on our install tooling (which the
      // customer's code can bring about, a hanging `preinstall`), the fixer
      // runs at our cost: the internal guard reserves the run, or refuses it
      // at its limit. Any other run follows the ordinary rules and is never
      // refused here.
      beforeFixer: async () => {
        if (!ourToolingRefusal() || !dbConfigured) return null;
        const refusal = await admitOurCostRunForChat({
          chatId,
          versionId: currentVersionId,
          runKey: ourCostRunKey ?? `repair-route:${currentVersionId}:${crypto.randomUUID()}`,
          reason: "repair_route_our_tooling",
          reserve: true,
        });
        if (!refusal) ourCostReserved = true;
        return refusal;
      },
      onAttemptPromotion: async (projectContent, method, options) => {
        const promote = await promoteIfPostRepairGatePasses({
          projectContent,
          method,
          verifyDeadlineEpochMs: options?.verifyDeadlineEpochMs,
        });
        return {
          promoted: promote.ok,
          payload: { newVersionId: promote.newVersionId },
        };
      },
    });

    llmPasses = loopResult.llmPasses;
    const deterministic = loopResult.method === "deterministic";
    const newVersionId = loopResult.payload?.newVersionId ?? null;

    if (loopResult.noContext) {
      // Nothing to repair: no fixer ran, so a free booking goes back.
      await releaseBookedRepair();
      logRepair(
        chatId,
        currentVersionId,
        "llm",
        false,
        llmPasses,
        loopResult.remainingErrors,
        loopResult.earlyStopReason,
        repairContext.qualityGateMeta,
        loopResult.errorManifest,
      );
      // #260 Codex P2: a concurrent user edit advanced files_json during the
      // promotion attempt (stale_base), so onNoContext deliberately skipped
      // failing the version. Surface it as superseded — the finally-block
      // re-verify settles B on a fresh lease — instead of a plain no-context
      // result that would imply B itself is unrepairable. (The post-loop
      // stale-base branch below is unreachable here: noContext returns first.)
      if (staleBaseNoOp) {
        await createEngineVersionErrorLogs([
          {
            chatId,
            versionId: currentVersionId,
            level: "warning" as const,
            category: "server-repair",
            message:
              "Repair not finalized: files_json advanced (concurrent edit); version not failed from stale repair.",
            meta: { serverOwned: false, staleBaseNoOp: true },
          },
        ]).catch((err) => {
          console.warn("[repair] Failed to log stale-base skip (no-context):", err);
        });
        return repairResult({
          repaired: false,
          deterministic: false,
          remainingErrors: loopResult.remainingErrors,
          status: "superseded",
          reason: "Versionen ändrades under reparationen — den här reparationen sparades inte.",
        });
      }
      return repairResult({
        repaired: false,
        deterministic: false,
        remainingErrors: loopResult.remainingErrors,
      });
    }

    // #260 Codex P2 (stale-base before fail): a non-promoted repair whose
    // promotion gate did not pass never reached saveRepairedFiles, so
    // `staleBaseNoOp` can still be false even if a concurrent user edit advanced
    // files_json past the repaired-from snapshot. Re-read and compare before
    // failing so we never finalize the user's newer edit B from this stale
    // repair(A); the finally after() re-verify settles B instead.
    if (!loopResult.promoted && dbConfigured && !staleBaseNoOp) {
      const currentSnapshot = await getVersionFilesSnapshot(currentVersionId).catch(() => null);
      if (currentSnapshot && currentSnapshot.filesJson !== baseFilesJson) {
        staleBaseNoOp = true;
      }
    }

    // PR E (`SM-223`): the guard on our cost refused the fixer. No fixer ran;
    // the run is ours as it would have been (a paid request stopped as
    // `our_fault`, the booking back, no verdict), but it is not counted again.
    // The version is failed as after a fixer that could not repair it.
    const guardRefusal = loopResult.ourCostGuard;
    if (guardRefusal) {
      await settleOurFaultRun(currentVersionId, "repair_route_our_cost_guard", { countInGuard: false });
      if (dbConfigured && !staleBaseNoOp) {
        ownershipLost = !(await failAfterRepair(currentVersionId,
          "Server repair not run: the limit for repairs at our cost was reached. Nothing was charged.", null));
      }
      logRepair(chatId, currentVersionId, "llm", false, 0, loopResult.remainingErrors, null,
        repairContext.qualityGateMeta, loopResult.errorManifest);
      return NextResponse.json(
        {
          success: false,
          repaired: false,
          error: ourCostGuardMessage(guardRefusal),
          code: OUR_COST_GUARD_CODE,
          retryable: false,
          reopensAt: guardRefusal.reopensAt.toISOString(),
        },
        { status: 409 },
      );
    }

    // Point 4 of the review of #2246: the fixer's provider failed, so the run
    // ended in our fault, not the caller's. A booking goes back, also a paid
    // one; a paid request is stopped as `our_fault` (SM-180's rule) and the
    // version gets no `rejected` verdict from this run.
    // M1 on #2246: so did a gate that refused only on our own install tooling,
    // when no check of this run refused the code.
    // F3 on #2254 (PR E, the owner's decision 2026-12-14): so did our time
    // budget running out, when no check of this run refused the code. It
    // costs 0 and counts in the guard on our cost, like the gate's own
    // deadline (`repair_route_gate_unavailable` in the catch).
    const syntaxRefused = loopResult.remainingErrors > 0 || loopResult.improvedSyntax;
    const providerFault = loopResult.fixerProviderFault === true && !loopResult.promoted;
    const toolingFault = !loopResult.promoted && ourToolingRefusal(syntaxRefused);
    const timeBudgetFault = !loopResult.promoted && loopResult.earlyStopReason === "time_budget_exceeded" &&
      routeVerdict(syntaxRefused) === null;
    const ourFault = providerFault || toolingFault || timeBudgetFault;
    if (ourFault) {
      if (providerFault) await settleOurFaultRun(currentVersionId, "repair_route_provider_fault");
      else if (toolingFault) await settleOurFaultRun(currentVersionId, "repair_route_our_tooling");
      else await settleOurFaultRun(currentVersionId, "repair_route_time_budget");
    }

    if (!loopResult.promoted && dbConfigured && !staleBaseNoOp) {
      const stopSuffix = loopResult.earlyStopReason ? ` (${loopResult.earlyStopReason})` : "";
      // Keep this stored summary consistent with the JSON `reason` below: when
      // the loop stopped on the wall-clock budget the cause is time, not an
      // unresolved gate, so don't blame the gate (Bugbot #318).
      const failSummary = missingProtectedGate.block
        ? missingProtectedGate.block.failSummary
        : loopResult.earlyStopReason === "time_budget_exceeded"
          ? `Server repair stopped after ${llmPasses} attempt(s): time budget exceeded before the errors could be resolved${loopResult.remainingErrors === 0 ? "" : ` (${loopResult.remainingErrors} syntax error(s) remaining)`}.`
          : loopResult.remainingErrors === 0
            ? `Server repair could not resolve the quality gate after ${llmPasses} attempt(s): code is syntactically valid but typecheck/build still fails${stopSuffix}.`
            : `Server repair incomplete after ${llmPasses} attempt(s): ${loopResult.remainingErrors} syntax error(s) remain${stopSuffix}.`;
      // F07 (N1 on #2230): the version keeps the code it had, and a rejection
      // needs the route's own checks to have refused that code in this run: the
      // gate failed it, a protected file is missing, or the server's syntax
      // check found errors (still there, or fixed only in the unsaved
      // candidate). Without such a refusal there is no verdict; a run that
      // ended in our fault (above, also our time budget since PR E) gives none.
      ownershipLost = !(await failAfterRepair(currentVersionId, failSummary,
        ourFault ? null : routeVerdict(syntaxRefused)));
    } else if (staleBaseNoOp) {
      // #260 Codex P2: skip failing the version — a concurrent user edit
      // advanced files_json past the repaired-from snapshot, so finalizing it
      // as failed would discard the user's newer edit's status from a stale
      // repair. Surface it as superseded instead.
      await createEngineVersionErrorLogs([
        {
          chatId,
          versionId: currentVersionId,
          level: "warning" as const,
          category: "server-repair",
          message:
            "Repair not finalized: files_json advanced (concurrent edit); version not failed from stale repair.",
          meta: { serverOwned: false, staleBaseNoOp: true },
        },
      ]).catch((err) => {
        console.warn("[repair] Failed to log stale-base skip:", err);
      });
    }

    logRepair(
      chatId,
      currentVersionId,
      deterministic ? "deterministic" : "llm",
      loopResult.promoted,
      llmPasses,
      loopResult.remainingErrors,
      loopResult.earlyStopReason,
      repairContext.qualityGateMeta,
      loopResult.errorManifest,
    );

    return repairResult({
      repaired: loopResult.promoted,
      deterministic,
      newVersionId,
      remainingErrors: loopResult.remainingErrors,
      improvedSyntax: loopResult.improvedSyntax,
      earlyStopReason: loopResult.earlyStopReason,
      status: loopResult.promoted
        ? "repair_available"
        : staleBaseNoOp || ownershipLost
          ? "superseded"
          : "completed",
      reason: loopResult.promoted
        ? "Serverreparation finns sparad och väntar på att accepteras."
        : staleBaseNoOp
          ? "Versionen ändrades under reparationen — den här reparationen sparades inte."
          : ownershipLost
            ? "En annan körning tog över versionen — den här reparationen sparades inte."
            : missingProtectedGate.block
              ? missingProtectedGate.block.userReason
              : loopResult.noContext
              ? "Ingen åtgärdbar felinformation hittades, så ingen automatisk reparation kördes."
              : loopResult.earlyStopReason === "blocker_regression"
                ? "Reparationen ångrades: ändringen skapade ett nytt fel som inte fanns innan. Filerna är kvar som de var — beskriv felet i chatten eller redigera filen manuellt."
                : loopResult.earlyStopReason === "blocker_unresolved"
                  ? "Reparationen stoppades: samma fel fanns kvar efter två försök. Beskriv felet i chatten eller redigera filen manuellt."
                  : loopResult.earlyStopReason === "time_budget_exceeded"
                    ? `Reparationen avbröts: tidsbudgeten tog slut innan felen kunde lösas.${timeBudgetFault ? " Avbrottet låg hos oss och kostade ingenting." : ""} Försök igen eller redigera filen manuellt.`
                    : loopResult.remainingErrors === 0
                      ? `Automatisk reparation kunde inte lösa bygg-/typfelet efter ${llmPasses} försök (koden är syntaktiskt korrekt men quality-gaten failar fortfarande). Prova en mindre eller mer specifik prompt, eller redigera filen manuellt.`
                      : `Automatisk reparation ofullständig efter ${llmPasses} försök: ${loopResult.remainingErrors} kvarstående syntaxfel. Prova en mindre eller mer specifik prompt, eller redigera filen manuellt.`,
    });
  } catch (err) {
    console.error("[repair] Error:", err);
    // P2 on the final review of #2246 (G1): a throw that reaches here is our
    // own failure: our code threw, or the verify lane was unreachable or ran
    // past its deadline (`QualityGateUnavailableError`, below). It is settled
    // like the fixer's provider fault: a paid request is stopped as
    // `our_fault`, the booking goes back (also a paid one), and the version
    // gets no verdict. What the route refuses as the caller's (an invalid body,
    // no account, a refused preflight) answers before any booking and never
    // throws, so nothing of it is settled here.
    // F1 on the review of #2254 (N1): only when no check of this run had
    // refused the code and no repair was saved. A verdict the route already
    // has stays (`rejected`, counted as before) and only a free booking goes
    // back; a saved repair is charged as before.
    // N3 on #2254 (PR E): a booking that produced a saved repair was used,
    // free or not, so it never goes back.
    const caughtVerdict = routeVerdict();
    if (internalVersionId && caughtVerdict === null && !repairSaved) {
      await settleOurFaultRun(internalVersionId,
        err instanceof QualityGateUnavailableError ? "repair_route_gate_unavailable" : "repair_route_crash");
    } else if (!repairSaved) {
      await releaseBookedRepair();
    }
    // #260 Codex P2 (no fail of B from a stale repair): a crash must NOT finalize
    // the user's newer edit B as failed from the abandoned stale repair(A).
    // staleBaseNoOp may not be set yet if the throw preceded the promotion
    // attempt / no-context / post-loop recheck, so re-read the base here too: if
    // files_json advanced past this run's snapshot, mark it superseded so the
    // finally after() re-verify (plus the lease-safe readiness watchdog) settle B
    // instead of failing it.
    if (dbConfigured && internalVersionId && !staleBaseNoOp && baseFilesJsonForRecovery) {
      const current = await getVersionFilesSnapshot(internalVersionId).catch(() => null);
      if (current && current.filesJson !== baseFilesJsonForRecovery) {
        staleBaseNoOp = true;
      }
    }
    // Unreachable verify lane (network / timeout / preview-host down): the
    // post-repair gate never evaluated the repaired code, so finalizing the
    // version as failed would be a false-RED verdict about infra — prod chat
    // 1c34592c v3 got `Repair crashed: fetch failed` although its only problem
    // was the Fly preview-host being unreachable. Mirror quality-gate/route.ts:
    // reset the row to the honest `pending` resting state (retryable; the
    // readiness watchdog still backstops a chronically unverifiable version)
    // and surface a retryable 503 instead of a hard 500.
    if (err instanceof QualityGateUnavailableError) {
      if (dbConfigured && internalVersionId && !staleBaseNoOp && caughtVerdict) {
        // F1 on the review of #2254: a check of this run had already refused
        // the code before the lane was lost, so the version is failed with
        // that verdict, not reset to `pending`.
        await failAfterRepair(internalVersionId, "Repair could not re-verify the code; an earlier check refused it.",
          caughtVerdict);
      } else if (dbConfigured && internalVersionId && !staleBaseNoOp) {
        await resetVersionVerificationToPending(internalVersionId, undefined, leaseRunId).catch(
          (resetErr) => {
            console.warn(
              "[repair] Failed to reset version to pending after unavailable verify lane:",
              resetErr,
            );
          },
        );
      }
      return NextResponse.json(
        {
          error: err.message,
          code: "quality_gate_unavailable",
          retryable: err.retryable,
          hint: QUALITY_GATE_SETUP_HINT,
        },
        { status: 503 },
      );
    }
    if (dbConfigured && internalVersionId && !staleBaseNoOp) {
      // F07 (N1 on #2230), F1 on the review of #2254: `rejected` when the
      // route's checks had already refused the code in this run, else no
      // verdict (a crash with no verdict is ours, settled above).
      await failAfterRepair(internalVersionId, "Repair crashed unexpectedly.", caughtVerdict);
    }
    return NextResponse.json({ error: "Repair failed" }, { status: 500 });
  } finally {
    // PR E: a run the guard reserved before its fixer that did not end in our
    // fault (a saved repair, a refused code) gives its place back.
    if (ourCostReserved && !ourFaultSettled && resolvedChatId && ourCostRunKey) {
      await releaseOurCostRunForChat({ chatId: resolvedChatId, runKey: ourCostRunKey });
    }
    // Point 5 of the review of #2246: a run that saved nothing (no context, a
    // stale base, a failed gate, a crash) gives the open repair back to the
    // request whose code is still on the version, under the marker's lock and
    // only while the place is still this request's.
    const mark = openRepairMark;
    if (mark && !repairSaved && resolvedChatId && internalVersionId) {
      await restoreQualityGateOpenRepair({
        chatId: resolvedChatId,
        versionId: internalVersionId,
        claimKey: mark.claimKey,
        previous: mark.previous,
      }).catch((err) => {
        console.warn("[repair] Failed to restore the open repair:", err);
      });
    }
    if (leaseRunId && internalVersionId) {
      await releaseVersionLease(internalVersionId, leaseRunId).catch(() => {});
    }
    // #260 Codex P2 (stale-base re-verify): a concurrent user edit advanced
    // files_json past the repaired-from snapshot, so the repair no-op'd
    // (stale_base) and we did NOT fail the version. Re-verify the current files
    // (B) on a fresh lease — scheduled via after() so it runs AFTER the response
    // (and after this run's lease is released above), never as a detached
    // fire-and-forget promise. B then reaches an honest terminal state instead
    // of lingering in `repairing` (where the readiness watchdog could fail it).
    if (staleBaseNoOp && internalVersionId && resolvedChatId) {
      const reverifyChatId = resolvedChatId;
      const reverifyVersionId = internalVersionId;
      // #260 Codex P2 (route re-verify build-gate): thread the build-origin
      // signal so a build/preview-start repair re-verifies B with `build` in the
      // gate, not the typecheck-only lane. If a concurrent verify already holds
      // `inflight` for this version, triggerServerVerification returns early and
      // this callback no-ops — the readiness watchdog (lease-safe
      // failVersionVerificationIfUnleased; targets `repairing`) is the backstop
      // for that residual edge, so the row never stays stuck. See
      // BUG-SWARM-BACKLOG.md (#265 Bugbot MEDIUM: deferred re-verify inflight).
      const reverifyForce = reverifyForceBuildCheck;
      // `after()` körs EFTER responsen och därmed utanför requestens
      // kontext-scope. Utan ett eget scope här skulle re-verifieringens
      // verifier-/RepairGate-anrop bli oattribuerade.
      const reverifyOwner = getLlmUsageContext();
      after(async () => {
        await runWithLlmUsageContext(
          {
            chatId: reverifyChatId,
            versionId: reverifyVersionId,
            userId: reverifyOwner.userId ?? null,
          },
          () =>
            triggerServerVerification({
              chatId: reverifyChatId,
              versionId: reverifyVersionId,
              forceBuildCheck: reverifyForce,
            }).catch(() => {}),
        );
      });
    }
  }
}

function logRepair(
  chatId: string,
  versionId: string,
  method: "deterministic" | "llm",
  repaired: boolean,
  llmPasses: number,
  remainingErrors?: number,
  earlyStopReason?: ServerRepairEarlyStop | null,
  qualityGateMeta?: {
    verifyLaneDurationMs?: number | null;
    firstFailureCheck?: string | null;
    jobStartedAt?: string | null;
    jobFinishedAt?: string | null;
  },
  errorManifest?: import("@/lib/gen/verify/repair-loop").RepairErrorManifest | null,
) {
  if (!dbConfigured) return;
  // Fas 0: kanonisk taxonomi. Ersätter den tidigare fritext-ternären som
  // loggade "0 errors remain" även när gaten failade på ren syntax (nu
  // korrekt `syntax_clean_gate_failed`). Meddelande + `meta.outcome` kommer
  // från samma resolver.
  const { message } = resolveServerRepairOutcome({
    method,
    repaired,
    remainingErrors,
    earlyStopReason,
  });
  createEngineVersionErrorLogs([
    {
      chatId,
      versionId,
      level: repaired ? ("info" as const) : ("warning" as const),
      category: "server-repair",
      message,
      meta: buildServerRepairOutcomeMeta({
        method,
        llmPasses,
        repaired,
        remainingErrors,
        earlyStopReason,
        verifyLaneDurationMs: qualityGateMeta?.verifyLaneDurationMs ?? 0,
        firstFailureCheck: qualityGateMeta?.firstFailureCheck ?? null,
        jobStartedAt: qualityGateMeta?.jobStartedAt ?? null,
        jobFinishedAt: qualityGateMeta?.jobFinishedAt ?? null,
        serverOwned: false,
        errorManifest: errorManifest ?? null,
      }),
    },
  ]).catch((err) => {
    console.warn("[repair] Failed to log repair:", err);
  });
}
