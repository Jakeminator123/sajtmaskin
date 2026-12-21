import { NextResponse } from "next/server";
import { z } from "zod";
import { FREE_GENERATION_ACCOUNT_PROMISE } from "@/lib/credits/pricing";
import { withRateLimit } from "@/lib/rate-limit";
import { runWithLlmUsageContext, safeUsageOwnerId, setLlmUsageContext } from "@/lib/observability/llm-usage";
import { getEngineVersionForChatByIdForRequest, getRequestUserId } from "@/lib/tenant";
import { acquireVersionLease, releaseVersionLease } from "@/lib/db/chat-repository-pg";
import { getVersionFilesSnapshot } from "@/lib/gen/version-manager";
import type { settleGenerationBillingAfterVerification } from "@/lib/db/services/generation-billing";
import { qualityGateHttpResponse } from "@/lib/gen/verify/server-verify/quality-gate-http";
import { qualityGateStopCause, qualityGateStopVerdict, type QualityGateOutcome } from "@/lib/gen/verify/server-verify/quality-gate-outcome";
import { QualityGateRunCrashedError, runVersionQualityGateUnderLease } from "@/lib/gen/verify/server-verify/quality-gate-run";
import { DESIGN_PREVIEW_QUALITY_GATE_CHECKS, QUALITY_GATE_CHECK_VALUES } from "@/lib/gen/verify/quality-gate-checks";

export const runtime = "nodejs";
export const maxDuration = 950;
const requestSchema = z.object({
  versionId: z.string().trim().min(1).max(200),
  /**
   * Explicit canonical gate selection for deterministic F3 release checks.
   * `integrationsBuild` is accepted only for a tenant-scoped integrations row
   * and re-runs the shared F3 readiness/Product Postcheck gate before verify.
   */
  gate: z.enum(["designPreview", "integrationsBuild"]).optional(),
  // Default to the canonical F2 design-preview lane (`DESIGN_PREVIEW_QUALITY_GATE_CHECKS`)
  // so that if `manifest.json` `qualityGateTiers.designPreview` is widened
  // (e.g. to add `lint`), the route default tracks it instead of silently
  // staying on a hardcoded `["typecheck"]`.
  checks: z
    .array(z.enum(QUALITY_GATE_CHECK_VALUES))
    .min(1, "At least one quality gate check is required.")
    .optional()
    .default([...DESIGN_PREVIEW_QUALITY_GATE_CHECKS]),
});

const MAX_ENGINE_RESOURCE_ID_CHARS = 200;

/**
 * SM-195 (the owner's decision 2026-12-14): a version with a saved repair
 * awaiting acceptance still holds the files the repair replaces. The gate is
 * not run on them: 409, no verdict, the version and its order as they were.
 * The repair route and the chain reach the gate internally, not through here.
 */
function repairAwaitingAcceptanceResponse() {
  return NextResponse.json(
    {
      error:
        "Versionen har en sparad reparation som väntar på att accepteras. Acceptera den i stället för att köra grinden på de gamla filerna.",
      code: "repair_awaiting_acceptance",
      retryable: false,
    },
    { status: 409 },
  );
}

export async function POST(req: Request, ctx: { params: Promise<{ chatId: string }> }) {
  // Quality-gaten är VM-baserad och gör inga LLM-anrop. Kontexten behåller
  // ändå versionsägarskapet för observability och framtida deterministiska
  // verifiersteg; en separat /repair-request äger eventuell betald RepairGate.
  return withRateLimit(req, "engine:quality-gate", () =>
    runWithLlmUsageContext({}, () => handlePOST(req, ctx)),
  );
}

async function handlePOST(req: Request, ctx: { params: Promise<{ chatId: string }> }) {
  try {
    const { chatId } = await ctx.params;

    if (!chatId || chatId.length > MAX_ENGINE_RESOURCE_ID_CHARS) {
      return NextResponse.json({ error: "Invalid chat ID" }, { status: 400 });
    }

    const body = await req.json().catch(() => ({}));
    const validation = requestSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(
        { error: "Validation failed", details: validation.error.issues },
        { status: 400 },
      );
    }

    const { versionId, gate } = validation.data;
    const usageOwnerId = await safeUsageOwnerId(() => getRequestUserId(req));
    setLlmUsageContext({
      chatId,
      versionId,
      // Behåll explicit ägare även om dagens quality-gate är helt deterministisk.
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

    const scopedVersion = await getEngineVersionForChatByIdForRequest(req, chatId, versionId);
    if (!scopedVersion) {
      return NextResponse.json({ error: "Version not found for chat" }, { status: 404 });
    }
    // SM-195: before the lease and any write.
    if (scopedVersion.version.verification_state === "repair_available") return repairAwaitingAcceptanceResponse();
    const internalVersionId = scopedVersion.version.id;

    let lease;
    try {
      lease = await acquireVersionLease(internalVersionId, "server_verify");
    } catch {
      return NextResponse.json({ error: "Version lease unavailable (database error). Try again shortly.", code: "lease_unavailable", retryable: true }, { status: 503 });
    }
    if (!lease) return NextResponse.json({ error: "Version is busy (another verify/repair job holds the lock). Try again shortly.", code: "version_busy" }, { status: 409 });
    try {
      const snapshot = await getVersionFilesSnapshot(internalVersionId);
      if (!snapshot?.files.length) return NextResponse.json({ error: "No files found for version" }, { status: 404 });
      // SM-195: a repair saved after the read above; the finally releases the lease.
      if (snapshot.verificationState === "repair_available") return repairAwaitingAcceptanceResponse();
      const settle = async (target: Omit<Parameters<typeof settleGenerationBillingAfterVerification>[0], "chatId" | "versionId" | "userId">) => {
        try {
          const { settleGenerationBillingAfterVerification } = await import("@/lib/db/services/generation-billing");
          await settleGenerationBillingAfterVerification({ chatId, versionId: internalVersionId, userId: usageOwnerId, ...target });
        } catch (error) {
          console.warn("[quality-gate] Billing settlement deferred:", error instanceof Error ? error.message : String(error));
        }
      };
      let outcome: QualityGateOutcome;
      try {
        outcome = await runVersionQualityGateUnderLease({ chatId, versionId: internalVersionId,
          holderRunId: lease.runId, snapshot, gate });
      } catch (error) {
        // D04: the lane started and our code crashed; the version is failed as our fault.
        if (error instanceof QualityGateRunCrashedError) await settle({ qualityGateVerdict: "our_fault", ordinaryOnly: true });
        throw error;
      }
      // D04: the gate's verdict on a version it failed for good, settled while this route still holds the lease.
      const qualityGateVerdict = qualityGateStopVerdict(outcome);
      // An install on our tooling is named for the guard on our cost (PR E), never a cap of the customer's.
      const stopCause = qualityGateStopCause(outcome);
      await settle({
        quickVerificationTerminal: ["failed", "promotion_blocked", "superseded"].includes(outcome.kind),
        quickVerificationRevision: snapshot.filesRevision,
        ...(qualityGateVerdict && { qualityGateVerdict }),
        ...(stopCause && { qualityGateStopCause: stopCause }),
      });
      const http = qualityGateHttpResponse(outcome);
      return NextResponse.json(http.body, { status: http.status });
    } catch {
      return NextResponse.json({ error: "Quality gate pre-checks failed before verification started. Try again shortly.", code: "quality_gate_unavailable", retryable: true }, { status: 503 });
    } finally {
      await releaseVersionLease(internalVersionId, lease.runId).catch(() => {});
    }
  } catch (err) {
    console.error("[quality-gate] Error:", err);
    return NextResponse.json({ error: "Quality gate failed" }, { status: 500 });
  }
}
