import { updateVersionFiles } from "@/lib/db/chat-repository-pg";
import type { EngineVersionVerificationState } from "@/lib/db/engine-version-lifecycle";
import { VersionLeaseHeldError } from "@/lib/db/version-lease-error";
import type { CodeFile } from "@/lib/gen/parser";
import { getVersionFilesSnapshot } from "@/lib/gen/version-manager";

/** Re-reads after a lost compare-and-swap before answering busy. */
const MAX_CONFLICT_RETRIES = 2;

/**
 * States in which verify/repair has already judged these files. A machine
 * fixup never writes over them: the write's `invalidateVerification` would turn
 * a promoted/passed version back into draft/pending, a failed one into pending
 * (publishable F2, false green) and wipe a pending repair offer.
 */
const SETTLED_VERIFICATION_STATES: ReadonlySet<EngineVersionVerificationState> = new Set([
  "passed",
  "failed",
  "repair_available",
  "superseded",
]);

export type VersionFilesRewriteOutcome<T> =
  | { kind: "no_files" }
  | { kind: "unchanged"; result: T }
  | { kind: "written"; result: T }
  /** The version already has a verdict: nothing written, not an error. */
  | { kind: "verdict_kept"; result: T }
  | { kind: "not_persisted" };

/**
 * Read-modify-write of a version's whole file set for the post-build machine
 * fixups (`normalize-text`, `validate-css`). The write is bound to the exact
 * `files_json` and verdict it was computed from (`expectedFilesJson`, same
 * idiom as `validate-images`), so a parallel fixup or a customer edit is never
 * overwritten: on a lost swap the files are re-read and `compute` runs again on
 * the new content. Content changes, so the verdict is invalidated — which is
 * why a version that verify/repair has already judged is left untouched
 * (`verdict_kept`), including one judged between this read and the write.
 *
 * A failed write while the files did NOT move is not a conflict: a foreign
 * verify/repair lease rethrows {@link VersionLeaseHeldError} (→ retryable 409),
 * anything else is `not_persisted`.
 */
export async function rewriteVersionFiles<T>(
  versionId: string,
  compute: (files: CodeFile[]) => { result: T; updatedFiles?: CodeFile[] },
): Promise<VersionFilesRewriteOutcome<T>> {
  let failed: { filesJson: string; error: VersionLeaseHeldError | null } | null = null;
  for (let attempt = 0; attempt <= MAX_CONFLICT_RETRIES; attempt += 1) {
    const snapshot = await getVersionFilesSnapshot(versionId);
    if (!snapshot?.files.length) return { kind: "no_files" };
    const verdictKept =
      snapshot.releaseState === "promoted" ||
      SETTLED_VERIFICATION_STATES.has(snapshot.verificationState);
    if (!verdictKept && failed && snapshot.filesJson === failed.filesJson) break;
    const { result, updatedFiles } = compute(snapshot.files);
    if (!updatedFiles) return { kind: "unchanged", result };
    if (verdictKept) return { kind: "verdict_kept", result };
    try {
      const wrote = await updateVersionFiles(versionId, JSON.stringify(updatedFiles), {
        expectedFilesJson: snapshot.filesJson,
        expectedVerificationState: snapshot.verificationState,
        expectedReleaseState: snapshot.releaseState,
        invalidateVerification: true,
      });
      if (wrote) return { kind: "written", result };
      failed = { filesJson: snapshot.filesJson, error: null };
    } catch (err) {
      if (!(err instanceof VersionLeaseHeldError)) throw err;
      failed = { filesJson: snapshot.filesJson, error: err };
    }
  }
  if (failed?.error) throw failed.error;
  return { kind: "not_persisted" };
}
