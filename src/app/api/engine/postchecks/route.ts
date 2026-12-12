import { randomUUID, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { listServerPostcheckCandidates } from "@/lib/db/chat-repository-pg";
import { runVersionPostchecks, type VersionVerificationOutcome } from "@/lib/gen/verify/server-verify";

// Unscheduled local declaration, not evidence of deployed platform capacity.
export const maxDuration = 950;

/** Existing versions one run may take. Selection and the loop both stop here. */
const MAX_VERSIONS_PER_RUN = 2;

/**
 * Execution only (F23/F24). The scheduler's trigger stays authenticated with
 * this environment's own `CRON_SECRET`; without one every call is denied.
 *
 * The response is a bounded status: a run ID, counts per outcome kind and per
 * stop reason, never a version, chat or the chain's `outcome` body. Per-version
 * results go to the function log under the same run ID (`[postchecks schedule]`),
 * and the schedule's execution history lives in Vercel. Reading diagnostics is
 * therefore separate from this route: calling it always starts work.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  const supplied = req.headers.get("authorization") ?? "";
  const expected = secret ? `Bearer ${secret}` : "";
  if (!secret || Buffer.byteLength(supplied) !== Buffer.byteLength(expected) ||
      !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // This opt-in permits recovery work; it neither creates a schedule nor affects generation.
  if (process.env.SAJTMASKIN_POSTCHECKS_SCHEDULE_ENABLED !== "1") {
    return NextResponse.json({ ok: true, skipped: "disabled" });
  }
  const runId = randomUUID();
  // Vercel Schedules send the run's execution ID as `ce-id`; it only joins log lines.
  const executionId = boundedCode(req.headers.get("ce-id"), 128);
  const deadlineEpochMs = Date.now() + maxDuration * 1000 - 20_000;
  const outcomes = { continue: 0, stop: 0, superseded: 0 };
  const reasons: Record<string, number> = {};
  let selected = 0;
  try {
    const candidates = (await listServerPostcheckCandidates(MAX_VERSIONS_PER_RUN, deadlineEpochMs))
      .slice(0, MAX_VERSIONS_PER_RUN);
    selected = candidates.length;
    for (const candidate of candidates) {
      if (Date.now() >= deadlineEpochMs) break;
      // The chain claims the version under its own lease; a busy version stops as `lease_busy`.
      const outcome = await runVersionPostchecks({ ...candidate, entry: "resume", trigger: "schedule", deadlineEpochMs });
      const reason = outcomeReason(outcome);
      outcomes[outcome.kind] += 1;
      if (reason) reasons[reason] = (reasons[reason] ?? 0) + 1;
      console.info("[postchecks schedule]", JSON.stringify({ runId, executionId, chatId: candidate.chatId,
        versionId: candidate.versionId, kind: outcome.kind, reason }));
    }
    const started = outcomes.continue + outcomes.stop + outcomes.superseded;
    return NextResponse.json({ ok: true, runId, selected, started, outcomes, reasons });
  } catch (error) {
    console.error("[postchecks schedule] run failed", JSON.stringify({ runId, executionId, selected }), error);
    return NextResponse.json({ error: "Postchecks unavailable", runId }, { status: 503 });
  }
}

/** Stop reasons and supersede causes are internal codes; anything else is counted as `other`. */
function outcomeReason(outcome: VersionVerificationOutcome): string | null {
  if (outcome.kind === "continue") return null;
  const raw = outcome.kind === "stop" ? outcome.reason : outcome.cause;
  return boundedCode(raw, 64) ?? "other";
}

function boundedCode(value: unknown, max: number): string | null {
  return typeof value === "string" && value.length <= max && /^[A-Za-z0-9_.:-]+$/.test(value) ? value : null;
}
