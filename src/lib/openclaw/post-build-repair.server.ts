import { getTelemetryForVersion } from "@/lib/db/services/generation-telemetry";
import { getLatestEngineVersionErrorLogs } from "@/lib/db/services/version-errors";

type RepairVersion = {
  id: string;
  files_revision: string | null;
  verification_state: string | null;
  repaired_files_json?: string | null;
};

/** Only a hard finding from the current revision can reopen the customer turn. */
export async function readPostBuildRepairRevision(version: RepairVersion): Promise<string | null> {
  const revision = version.files_revision;
  if (!revision || version.repaired_files_json) return null;
  if (version.verification_state !== "failed" && version.verification_state !== "pending") return null;

  const telemetry = await getTelemetryForVersion(version.id);
  const verdict = telemetry.find((row) => row.filesRevision === revision && row.qualityGateResult);
  if (verdict?.qualityGateResult === "preflight_failed" || verdict?.qualityGateResult === "verifier_failed") {
    return revision;
  }

  if (version.verification_state !== "failed") return null;
  // Server verification may have found a hard error after preflight. Use the
  // persisted verdict for the exact revision, even on a different instance.
  const logs = await getLatestEngineVersionErrorLogs(version.id, 30);
  const verificationLog = logs.find((row) =>
    row.category === "preflight:quality-gate" &&
    (row.meta as { filesRevision?: unknown } | null)?.filesRevision === revision,
  );
  return verificationLog?.level === "error" ? revision : null;
}
