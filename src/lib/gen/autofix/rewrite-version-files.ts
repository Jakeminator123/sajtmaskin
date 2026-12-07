import { updateVersionFiles } from "@/lib/db/chat-repository-pg";
import type { EngineVersionVerificationState } from "@/lib/db/engine-version-lifecycle";
import { VersionLeaseHeldError } from "@/lib/db/version-lease-error";
import type { CodeFile } from "@/lib/gen/parser";
import { getVersionFilesSnapshot } from "@/lib/gen/version-manager";

/** Re-reads after a lost compare-and-swap before answering busy. */
const MAX_CONFLICT_RETRIES = 2;

/**
 * States with a pending decision on these files. A machine fixup writes
 * nothing: every `updateVersionFiles` write clears `repairedFilesJson` /
 * `repairAvailableAt`, which would wipe the customer's repair offer, and a
 * superseded verify must stay as the newer version left it.
 */
const HELD_VERIFICATION_STATES: ReadonlySet<EngineVersionVerificationState> = new Set([
  "repair_available",
  "superseded",
]);

/**
 * States in which verify/repair has already judged these files. The fixup is
 * written WITHOUT `invalidateVerification`, so the verdict (state, release,
 * summary, promoted-at) stays exactly as it is — the base-branch outcome. No
 * repair payload is lost: every writer of these states clears it already.
 */
const JUDGED_VERIFICATION_STATES: ReadonlySet<EngineVersionVerificationState> = new Set([
  "passed",
  "failed",
]);

export type VersionFilesRewriteOutcome<T> =
  | { kind: "no_files" }
  | { kind: "unchanged"; result: T }
  | { kind: "written"; result: T }
  /** A repair offer or supersede is pending: nothing written, not an error. */
  | { kind: "verdict_kept"; result: T }
  | { kind: "not_persisted" };

/**
 * Read-modify-write of a version's whole file set for the post-build machine
 * fixups (`normalize-text`, `validate-css`). The write is bound to the exact
 * `files_json`, verification state and release state it was computed from
 * (`expectedFilesJson` etc., same idiom as `validate-images`), so a parallel
 * fixup, a customer edit or a verdict stamped in between is never overwritten:
 * on a lost swap the row is re-read and `compute` runs again on the new
 * content. Per state of that read:
 *  - `repair_available` / `superseded` → nothing written (`verdict_kept`);
 *  - `passed` / `failed` / `promoted` → written, verdict kept as it is;
 *  - otherwise (pending) → written with `invalidateVerification`.
 * These fixups never reset a verdict and never start a verification.
 *
 * A failed write while the row did NOT move is not a conflict: a foreign
 * verify/repair lease rethrows {@link VersionLeaseHeldError} (→ retryable 409),
 * anything else is `not_persisted`.
 */
export async function rewriteVersionFiles<T>(
  versionId: string,
  compute: (files: CodeFile[]) => { result: T; updatedFiles?: CodeFile[] },
): Promise<VersionFilesRewriteOutcome<T>> {
  type Snapshot = NonNullable<Awaited<ReturnType<typeof getVersionFilesSnapshot>>>;
  let failed: { snapshot: Snapshot; error: VersionLeaseHeldError | null } | null = null;
  for (let attempt = 0; attempt <= MAX_CONFLICT_RETRIES; attempt += 1) {
    const snapshot = await getVersionFilesSnapshot(versionId);
    if (!snapshot?.files.length) return { kind: "no_files" };
    if (
      failed &&
      snapshot.filesJson === failed.snapshot.filesJson &&
      snapshot.verificationState === failed.snapshot.verificationState &&
      snapshot.releaseState === failed.snapshot.releaseState
    ) {
      break;
    }
    const { result, updatedFiles } = compute(snapshot.files);
    if (!updatedFiles) return { kind: "unchanged", result };
    if (HELD_VERIFICATION_STATES.has(snapshot.verificationState)) {
      return { kind: "verdict_kept", result };
    }
    const judged =
      snapshot.releaseState === "promoted" ||
      JUDGED_VERIFICATION_STATES.has(snapshot.verificationState);
    try {
      const wrote = await updateVersionFiles(versionId, JSON.stringify(updatedFiles), {
        expectedFilesJson: snapshot.filesJson,
        expectedVerificationState: snapshot.verificationState,
        expectedReleaseState: snapshot.releaseState,
        ...(judged ? {} : { invalidateVerification: true }),
      });
      if (wrote) return { kind: "written", result };
      failed = { snapshot, error: null };
    } catch (err) {
      if (!(err instanceof VersionLeaseHeldError)) throw err;
      failed = { snapshot, error: err };
    }
  }
  if (failed?.error) throw failed.error;
  return { kind: "not_persisted" };
}
