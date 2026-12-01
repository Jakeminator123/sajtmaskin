import { OPENCLAW } from "@/lib/config";
import { readLiveReviewGrant } from "@/lib/db/services/live-review-grants";
import {
  abandonLiveReviewRun,
  beginPaidLiveReviewAttempt,
  claimLiveReviewRun,
  completeLiveReviewRun,
  deleteLiveReviewScreenshotUrls,
  deletePreviousLiveReviewBlobs,
  isLiveReviewHeldContext,
  purgeExpiredLiveReviewBlobs,
  waitForLiveReviewRun,
  type ClaimedLiveReview,
  type LiveReviewHeldContext,
} from "@/lib/db/services/live-review-runs";
import {
  isLiveReviewAutoGrantEnabled,
  isLiveReviewEnabled,
  resolveLiveReviewAccess,
  type LiveReviewGrantRecord,
} from "@/lib/openclaw/live-review-access";
import { LIVE_REVIEW_CLAIM_WAIT_MS, LIVE_REVIEW_MAX_MODEL_ATTEMPTS, skippedLiveReviewResult } from "./live-review-claim";
import { hasCompletePilotPair, maybeAttachLiveReview, shouldRunLiveReview, withFreshPilotFunction, withPilotAssessment } from "./live-review";
import type { DesignPlan } from "@/lib/builder/design-plan";
import {
  PILOT_EVIDENCE_REVISION,
  type LiveReviewResult,
  type LiveReviewScreenshotSet,
  type ProductDomSummary,
  type ReviewFinding,
  type UserRequestPinSource,
  type PilotReviewInput,
  type LiveReviewBaseline,
} from "./live-review-types";

export interface LiveReviewSession {
  captureEnabled: boolean;
  /**
   * `resolveLiveReviewAccess.allow` — fail-closed flag/grant/edit.
   * Inte samma sak som `captureEnabled` (claim/cache kan stänga capture
   * även när åtkomst finns).
   */
  allowed: boolean;
  pilotGranted?: boolean;
  claim: ClaimedLiveReview | null;
  earlyResult: LiveReviewResult | null;
  chatId: string;
  versionId: string;
  filesRevision: string | null;
  userId: string;
  held: LiveReviewHeldContext;
  deadlineAt: number;
}

export interface LiveReviewSessionDeps {
  readGrant?: typeof readLiveReviewGrant;
  claimRun?: typeof claimLiveReviewRun;
  waitForRun?: typeof waitForLiveReviewRun;
  completeRun?: typeof completeLiveReviewRun;
  abandonRun?: typeof abandonLiveReviewRun;
  deleteScreenshotUrls?: typeof deleteLiveReviewScreenshotUrls;
  beginPaidAttempt?: typeof beginPaidLiveReviewAttempt;
  deletePreviousBlobs?: typeof deletePreviousLiveReviewBlobs;
  purgeExpired?: typeof purgeExpiredLiveReviewBlobs;
  attachReview?: typeof maybeAttachLiveReview;
  flagEnabled?: boolean;
  editEnabled?: boolean;
  autoGrantEnabled?: boolean;
}

export async function beginLiveReviewSession(
  input: {
    chatId: string;
    versionId: string;
    filesRevision: string | null | undefined;
    userId: string;
    grant?: LiveReviewGrantRecord | null;
    pilotRequested?: boolean;
    held: LiveReviewHeldContext;
    deadlineAt: number;
  },
  deps: LiveReviewSessionDeps = {},
): Promise<LiveReviewSession> {
  const flagEnabled = deps.flagEnabled ?? isLiveReviewEnabled();
  const editEnabled = deps.editEnabled ?? OPENCLAW.editEnabled;
  const autoGrantEnabled = deps.autoGrantEnabled ?? isLiveReviewAutoGrantEnabled();
  const readPilotGrant = input.pilotRequested === true && flagEnabled && editEnabled;
  const grant =
    input.grant !== undefined
      ? input.grant
      : autoGrantEnabled && !readPilotGrant
        ? null
        : await (deps.readGrant ?? readLiveReviewGrant)(input.chatId);
  const access = resolveLiveReviewAccess({
    flagEnabled,
    editEnabled,
    autoGrantEnabled,
    grant,
  });
  const base = {
    captureEnabled: false,
    allowed: access.allow,
    pilotGranted: readPilotGrant && grant?.powersOn === true && grant.granted.includes("live_review"),
    claim: null,
    earlyResult: null as LiveReviewResult | null,
    chatId: input.chatId,
    versionId: input.versionId,
    filesRevision: input.filesRevision?.trim() || null,
    userId: input.userId,
    held: input.held,
    deadlineAt: input.deadlineAt,
  };
  if (!access.allow) {
    return { ...base, earlyResult: skippedLiveReviewResult(access.reason) };
  }
  if (!base.filesRevision) {
    return { ...base, earlyResult: skippedLiveReviewResult("missing_revision") };
  }
  if (
    !isLiveReviewHeldContext(input.held) ||
    input.held.chatId !== base.chatId || input.held.versionId !== base.versionId ||
    input.held.filesRevision !== base.filesRevision ||
    !Number.isFinite(input.deadlineAt) || Date.now() >= input.deadlineAt
  ) {
    return { ...base, earlyResult: skippedLiveReviewResult("preview_superseded") };
  }

  void (deps.purgeExpired ?? purgeExpiredLiveReviewBlobs)();

  const claim = await (deps.claimRun ?? claimLiveReviewRun)({
    chatId: input.chatId,
    versionId: input.versionId,
    filesRevision: base.filesRevision,
    userId: input.userId,
  });

  if (!claim) {
    return { ...base, earlyResult: skippedLiveReviewResult("review_error", "claim failed") };
  }
  if (claim.kind === "cached" || claim.kind === "cost_capped") {
    return {
      ...base,
      claim,
      earlyResult:
        claim.kind === "cost_capped" && claim.result.status === "skipped"
          ? skippedLiveReviewResult("cost_capped", claim.result.detail)
          : claim.result,
    };
  }
  if (claim.kind === "in_flight") {
    return { ...base, claim };
  }
  return { ...base, captureEnabled: true, claim };
}

export async function finishLiveReviewSession(
  session: LiveReviewSession,
  input: {
    skipped: boolean;
    findings: readonly ReviewFinding[];
    screenshots: LiveReviewScreenshotSet | null | undefined;
    domSummary: ProductDomSummary | null | undefined;
    versionNumber?: number | null;
    filesJson: string | null | undefined;
    userRequest: string;
    userRequestSource?: UserRequestPinSource;
    briefSummary: string;
    designPlan?: DesignPlan | null;
    pilot?: PilotReviewInput;
    baseline?: LiveReviewBaseline | null;
    isTargetCurrent?: () => Promise<boolean>;
  },
  deps: LiveReviewSessionDeps = {},
): Promise<LiveReviewResult> {
  const withEvidence = (result: LiveReviewResult) => {
    if (!input.pilot) return result;
    if (result.status === "completed" && result.pilot?.evidenceRevision === PILOT_EVIDENCE_REVISION &&
      result.pilot.designRevision === input.designPlan?.revision && result.pilot.route === input.pilot.route &&
      hasCompletePilotPair(result.screenshots)) {
      return withFreshPilotFunction(result, result.pilot, input.pilot.functionStatus);
    }
    return withPilotAssessment(result.status === "completed"
      ? skippedLiveReviewResult("pilot_incomplete_views")
      : result, { pilot: input.pilot, designPlan: input.designPlan, screenshots: input.screenshots });
  };
  if (session.earlyResult) return withEvidence(session.earlyResult);

  if (session.claim?.kind === "in_flight" && session.filesRevision) {
    return withEvidence(await (deps.waitForRun ?? waitForLiveReviewRun)({
      versionId: session.versionId,
      filesRevision: session.filesRevision,
      timeoutMs: Number.isFinite(session.deadlineAt) ? Math.max(0, Math.min(LIVE_REVIEW_CLAIM_WAIT_MS, session.deadlineAt - Date.now())) : 0,
    }));
  }

  if (session.claim?.kind !== "acquired") {
    return skippedLiveReviewResult("review_error", "no acquired claim");
  }

  const acquiredClaim = session.claim;
  const targetIsCurrent = async () =>
    Number.isFinite(session.deadlineAt) && Date.now() < session.deadlineAt &&
    (input.isTargetCurrent ? input.isTargetCurrent().catch(() => false) : true);
  const discardSuperseded = async () => {
    await (deps.deleteScreenshotUrls ?? deleteLiveReviewScreenshotUrls)(input.screenshots);
    return skippedLiveReviewResult("preview_superseded");
  };
  if (
    !isLiveReviewHeldContext(session.held) ||
    session.held.chatId !== session.chatId || session.held.versionId !== session.versionId ||
    session.held.filesRevision !== session.filesRevision ||
    session.held.chatId !== acquiredClaim.row.chatId ||
    session.held.versionId !== acquiredClaim.row.versionId ||
    session.held.filesRevision !== acquiredClaim.row.filesRevision
  ) return discardSuperseded();
  if (!(await targetIsCurrent())) {
    const discarded = await discardSuperseded();
    if (acquiredClaim.row.modelAttempts === 0) {
      await (deps.abandonRun ?? abandonLiveReviewRun)(acquiredClaim.row.id, acquiredClaim.row.claimedAt);
    }
    return discarded;
  }

  if (input.pilot) {
    const gate = shouldRunLiveReview({
      enabled: true, skipped: input.skipped, findings: input.findings, isFollowUp: false, pilot: true,
    });
    const reason = !gate.run ? gate.reason :
      !input.designPlan ? "pilot_missing_design_plan" :
      !hasCompletePilotPair(input.screenshots) ? "pilot_incomplete_views" :
      undefined;
    if (reason) {
      await (deps.deleteScreenshotUrls ?? deleteLiveReviewScreenshotUrls)(input.screenshots);
      if (acquiredClaim.row.modelAttempts === 0) {
        await (deps.abandonRun ?? abandonLiveReviewRun)(acquiredClaim.row.id, acquiredClaim.row.claimedAt);
      }
      return withEvidence(skippedLiveReviewResult(reason));
    }
  }

  if (session.claim.row.modelAttempts >= LIVE_REVIEW_MAX_MODEL_ATTEMPTS) {
    const capped = skippedLiveReviewResult("cost_capped");
    await (deps.completeRun ?? completeLiveReviewRun)({
      id: session.claim.row.id,
      result: capped,
      screenshots: input.screenshots,
    });
    return withEvidence(capped);
  }

  const reserveAttempt = () => (deps.beginPaidAttempt ?? beginPaidLiveReviewAttempt)({
    id: acquiredClaim.row.id,
    claimedAt: acquiredClaim.row.claimedAt,
    held: session.held,
    deadlineAt: session.deadlineAt,
  });
  const firstAttempt = await reserveAttempt();
  if (firstAttempt == null) {
    await (deps.deleteScreenshotUrls ?? deleteLiveReviewScreenshotUrls)(input.screenshots);
    if (session.filesRevision) {
      return withEvidence(await (deps.waitForRun ?? waitForLiveReviewRun)({
        versionId: session.versionId,
        filesRevision: session.filesRevision,
        timeoutMs: Number.isFinite(session.deadlineAt) ? Math.max(0, Math.min(LIVE_REVIEW_CLAIM_WAIT_MS, session.deadlineAt - Date.now())) : 0,
      }));
    }
    return skippedLiveReviewResult("claim_busy");
  }

  let attempts = firstAttempt;
  const attach = deps.attachReview ?? maybeAttachLiveReview;
  const result = await attach({
    enabled: true,
    skipped: input.skipped,
    findings: input.findings,
    screenshots: input.screenshots,
    domSummary: input.domSummary,
    versionId: session.versionId,
    chatId: session.chatId,
    versionNumber: input.versionNumber,
    filesJson: input.filesJson,
    userRequest: input.userRequest,
    userRequestSource: input.userRequestSource,
    briefSummary: input.briefSummary,
    designPlan: input.designPlan,
    pilot: input.pilot,
    baseline: input.baseline,
    filesRevision: session.filesRevision,
    deadlineAt: session.deadlineAt,
    isTargetCurrent: targetIsCurrent,
    reserveFallback: async () => {
      if (attempts >= LIVE_REVIEW_MAX_MODEL_ATTEMPTS) return "cost_capped";
      const nextAttempt = await reserveAttempt();
      if (nextAttempt == null) return "preview_superseded";
      attempts = nextAttempt;
      return null;
    },
  });

  // The critic may be slow enough for N+1 to commit while N is in flight.
  // Fence before completeRun and, critically, before deletePreviousBlobs;
  // otherwise late N would delete the newer revision's screenshots.
  if (!(await targetIsCurrent())) return discardSuperseded();

  const paid =
    result.status === "completed" ||
    (result.status === "skipped" &&
      (result.reason === "review_error" ||
        result.reason === "model_unavailable" ||
        result.reason === "invalid_model_output" ||
        result.reason === "cost_capped"));
  const assessment = input.pilot
    ? result.status === "completed" ? { ...result, screenshots: input.screenshots } : withEvidence(result)
    : result;
  if (!paid) {
    await (deps.deleteScreenshotUrls ?? deleteLiveReviewScreenshotUrls)(input.screenshots);
    // Even a skipped result cannot prove that a reserved model call was free.
    return assessment;
  }

  const persisted = await (deps.completeRun ?? completeLiveReviewRun)({
    id: session.claim.row.id,
    result: assessment,
    screenshots: input.screenshots,
    modelAttempts: attempts,
  }).catch(() => false);

  if (!persisted) {
    await (deps.deleteScreenshotUrls ?? deleteLiveReviewScreenshotUrls)(input.screenshots);
    // Keep the claim and its reserved count for a bounded lease takeover.
    return input.pilot
      ? withPilotAssessment(skippedLiveReviewResult("review_error", "result could not be stored"), {
        pilot: input.pilot, designPlan: input.designPlan,
      })
      : result;
  }

  // completeRun and the blob superseder are separate durable side effects.
  // Re-fence between them so a newly active N+1 can never have its screenshots
  // selected for deletion by late cleanup from N.
  if (!(await targetIsCurrent())) {
    return skippedLiveReviewResult("preview_superseded");
  }

  if (result.status === "completed" && session.filesRevision) {
    await (deps.deletePreviousBlobs ?? deletePreviousLiveReviewBlobs)({
      chatId: session.chatId,
      keepVersionId: session.versionId,
      keepFilesRevision: session.filesRevision,
    });
  }

  return assessment;
}
