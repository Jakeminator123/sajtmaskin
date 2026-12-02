import { getTelemetryForVersion } from "@/lib/db/services/generation-telemetry";
import { getLatestEngineVersionErrorLogs } from "@/lib/db/services/version-errors";
import type { Message } from "@/lib/db/chat-repository/types";
import { AGENT_BUILD_ORDER_PART, parseAgentBuildOrder } from "./agent-build-order";
import type { PostBuildRepairEvidence, PostBuildRepairExecution } from "./post-build-repair";

const POST_BUILD_REPAIR_PART = "sajtagent-post-build-repair";

export function postBuildRepairAttemptPart(
  execution: PostBuildRepairExecution, versionId: string, filesRevision: string,
) {
  return { type: POST_BUILD_REPAIR_PART, versionId, filesRevision, ...execution };
}

/** Bind to the engine user row that produced this version. No fallback to a different customer order. */
export function checkPostBuildRepairHistory(
  messages: readonly Message[],
  versionMessageId: string | null,
  execution: PostBuildRepairExecution,
): "allowed" | "origin_mismatch" | "duplicate" {
  const index = versionMessageId ? messages.findIndex((message) => message.id === versionMessageId) : -1;
  if (index < 0) return "origin_mismatch";
  const user = messages.slice(0, index + 1).findLast((message) => message.role === "user");
  const order = parseAgentBuildOrder(user?.ui_parts?.find((part) => part?.type === AGENT_BUILD_ORDER_PART));
  if (!order || order.agentActionId !== execution.baseActionId ||
      order.agentCustomerTurnId !== execution.agentCustomerTurnId) return "origin_mismatch";

  const attempted = messages.some((message) => message.ui_parts?.some((part) => part?.type === POST_BUILD_REPAIR_PART &&
    (part.attemptId === execution.attemptId ||
      (execution.trigger === "automatic" && part.agentCustomerTurnId === execution.agentCustomerTurnId))));
  return attempted ? "duplicate" : "allowed";
}

type RepairVersion = {
  id: string;
  files_revision: string | null;
  verification_state: string | null;
  repaired_files_json?: string | null;
};

/** Live verifier events can lead the durable result for the same version. */
export function isPostBuildRepairPending(version: RepairVersion): boolean {
  return !version.repaired_files_json &&
    (version.verification_state === "pending" || version.verification_state === "verifying" ||
      version.verification_state === "repairing");
}

const MAX_DIAGNOSTICS = 8;
const MAX_DIAGNOSTIC_LENGTH = 600;

type RepairLogMeta = {
  filesRevision?: string;
  issues?: Array<{ category?: string; severity?: string; file?: string; message?: string }>;
  repairDiagnostics?: string[];
};

/** A repairable, persisted diagnosis for the exact failed files is required. */
export async function readPostBuildRepairEvidence(version: RepairVersion): Promise<PostBuildRepairEvidence | null> {
  const filesRevision = version.files_revision;
  if (!filesRevision || version.repaired_files_json) return null;
  if (version.verification_state !== "failed" && version.verification_state !== "pending") return null;

  const records = await Promise.all([
    getTelemetryForVersion(version.id),
    getLatestEngineVersionErrorLogs(version.id, 30),
  ]).catch(() => null);
  if (!records) return null;
  const [telemetry, logs] = records;
  const verdict = telemetry.find((row) => row.filesRevision === filesRevision && row.qualityGateResult);
  const currentLogs = logs
    .map((row) => ({ ...row, meta: row.meta as RepairLogMeta | null }))
    .filter((row) => row.meta?.filesRevision === filesRevision);
  const gate = currentLogs.find((row) => row.category === "preflight:quality-gate");
  let diagnostics: string[] = [];
  if (gate) {
    // The latest server verdict for these files supersedes earlier preflight.
    if (version.verification_state === "failed" && gate.level === "error" &&
        Array.isArray(gate.meta?.repairDiagnostics)) {
      diagnostics = gate.meta.repairDiagnostics;
    }
  } else if (verdict?.qualityGateResult === "verifier_failed") {
    diagnostics = currentLogs.filter((row) => row.level === "error" &&
      row.category === "quality-gate:verifier-blocking").flatMap((row) => row.message ?? []);
  } else if (verdict?.qualityGateResult === "preflight_failed") {
    diagnostics = currentLogs.flatMap((row) =>
      row.level === "error" && row.category === "preflight:issues" && Array.isArray(row.meta?.issues)
        ? row.meta.issues.flatMap((issue) => issue.severity === "error" && issue.message &&
          (issue.category === "code_structure_failure" || issue.category === "dependency_install_failure")
            ? `${issue.file ? `${issue.file}: ` : ""}${issue.message}`
            : [])
        : []);
  }

  const diagnosis = [...new Set(diagnostics.filter((entry) => typeof entry === "string" && entry.trim())
    .map((entry) => entry.trim().slice(0, MAX_DIAGNOSTIC_LENGTH)))]
    .slice(0, MAX_DIAGNOSTICS).join("\n");
  return diagnosis ? { filesRevision, diagnosis } : null;
}
