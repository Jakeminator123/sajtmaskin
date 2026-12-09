import {
  getKnownBrokenImageReplacements,
  getPreferredVersion,
  getLatestVersion,
  getVersionById,
  type Version,
} from "@/lib/db/chat-repository-pg";
import type {
  EngineVersionReleaseState,
  EngineVersionVerificationState,
} from "@/lib/db/engine-version-lifecycle";
import { KOSTNADSFRI_DRAFT_EDIT_KIND } from "@/lib/kostnadsfri/draft-version";
import { devLogAppend } from "@/lib/logging/dev-log";
import { incIngressEvent } from "@/lib/observability/metrics";
import { parseCodeProject, type CodeFile } from "./parser";
import { applyKnownImageReplacementsToFiles } from "@/lib/utils/image-validator";
import { parseStoredCodeFilesJson } from "./stored-code-files";

export { isStoredCodeFileArray } from "./stored-code-files";
export {
  mergePackageJsonContent,
  mergeVersionFilesWithWarnings,
  type MergeWarning,
  type MergeResult,
} from "./version-file-merge";

/**
 * Extracts files from raw assistant content using the CodeProject parser.
 * Returns a JSON string suitable for storing in versions.files_json.
 */
export function parseFilesFromContent(content: string): string {
  const project = parseCodeProject(content);
  return JSON.stringify(project.files);
}

/** Parse `versions.files_json` into code files (e.g. preview bootstrap when markdown parse yields nothing). */
export function parseCodeFilesFromFilesJson(filesJson: string): CodeFile[] | null {
  return parseStoredCodeFilesJson(filesJson);
}

function parseStoredVersionFiles(
  filesJson: string,
  context: { versionId?: string; chatId?: string },
): CodeFile[] | null {
  try {
    return parseStoredCodeFilesJson(filesJson);
  } catch (error) {
    console.error("[version-manager] Failed to parse stored version files", {
      versionId: context.versionId ?? null,
      chatId: context.chatId ?? null,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * Retrieves parsed files for a given version ID.
 * Returns null if the version doesn't exist.
 */
export async function getVersionFiles(versionId: string): Promise<CodeFile[] | null> {
  const version = await getVersionById(versionId);
  if (!version) return null;
  return parseStoredVersionFiles(version.files_json, {
    versionId: version.id,
    chatId: version.chat_id,
  });
}

/**
 * Like {@link getVersionFiles} but also returns the EXACT `files_json` string
 * the parsed files were read from, in a single DB read. The repair flows
 * (#260 / Codex P2 #5) carry this raw string as the snapshot base so
 * `saveRepairedFiles` can bind its write to it (revision-binding without a
 * schema migration) and never publish a repair over a concurrent user edit.
 * Reading both from one row keeps `files` and `filesJson` mutually consistent.
 */
export async function getVersionFilesSnapshot(
  versionId: string,
): Promise<{
  files: CodeFile[];
  filesJson: string;
  lifecycleStage: "design" | "integrations";
  /** DB-generated md5 of `filesJson`; same row as the parsed files. */
  filesRevision: string | null;
  /** Same `getVersionById` row as `files` / `filesRevision` (L5 CAS). */
  verificationState: EngineVersionVerificationState;
  /** Release state read atomically with files and verification state. */
  releaseState: EngineVersionReleaseState;
  /** Verification summary read atomically for durable-hold recognition/CAS. */
  verificationSummary: string | null;
  /** Immutable edit provenance read from the same row for promotion/hold CAS. */
  editKind: string | null;
  /** F3 lineage — the F2 parent whose Product Postcheck guards promotion. */
  parentVersionId: string | null;
} | null> {
  const version = await getVersionById(versionId);
  if (!version) return null;
  const files = parseStoredVersionFiles(version.files_json, {
    versionId: version.id,
    chatId: version.chat_id,
  });
  if (!files) return null;
  return {
    files,
    filesJson: version.files_json,
    lifecycleStage: version.lifecycle_stage,
    filesRevision: version.files_revision ?? null,
    verificationState: version.verification_state,
    releaseState: version.release_state,
    verificationSummary: version.verification_summary ?? null,
    editKind: version.edit_kind ?? null,
    parentVersionId: version.parent_version_id ?? null,
  };
}

/**
 * Retrieves parsed files for the latest version of a chat.
 * Returns null if no versions exist.
 */
export async function getLatestVersionFiles(chatId: string): Promise<CodeFile[] | null> {
  const version = (await getPreferredVersion(chatId)) ?? (await getLatestVersion(chatId));
  if (!version) return null;
  return parseStoredVersionFiles(version.files_json, {
    versionId: version.id,
    chatId: version.chat_id,
  });
}

/**
 * 5-2 stale-base gate helper: the chat's current server-side canonical
 * version id — the preferred lifecycle row (newest non-failed), else the
 * newest by version number. The follow-up stream compares the version the
 * client *believes* is newest against this to return 409 when the client
 * built its request on a superseded base (another writer advanced the chat).
 * Mirrors the `preferred ?? latest` resolution finalize-design uses for its
 * own stale check. Returns null when the chat has no versions yet.
 */
export async function resolveChatPreferredVersionId(
  chatId: string,
): Promise<string | null> {
  const preferred = await getPreferredVersion(chatId);
  const version = preferred ?? (await getLatestVersion(chatId));
  return version?.id ?? null;
}

export type FollowUpPreviousBase = {
  files: CodeFile[];
  /** Revision of the exact files row, before any in-memory image heals. */
  filesRevision?: string | null;
  /** Version that actually supplied `files` after explicit→preferred→latest. */
  versionId: string | null;
  /** `selected_dossier_env_keys` from that same row — never a different "latest". */
  selectedDossierEnvKeys: string[];
};

function readSelectedDossierEnvKeys(version: Version | null | undefined): string[] {
  const raw = version?.selected_dossier_env_keys;
  return Array.isArray(raw)
    ? raw.filter((key): key is string => typeof key === "string" && key.length > 0)
    : [];
}

/**
 * The campaign draft a company saw before its first build is a reference for
 * the look, never code to build on: the build that follows runs as the chat's
 * first code generation (brief, scaffold and variant), not as an edit of the
 * draft's markup.
 */
function isReferenceOnlyVersion(version: Version): boolean {
  return version.edit_kind === KOSTNADSFRI_DRAFT_EDIT_KIND;
}

function emptyFollowUpBase(): FollowUpPreviousBase {
  return { files: [], versionId: null, selectedDossierEnvKeys: [] };
}

/**
 * Canonical follow-up base: `engine_versions.files_json` for the explicitly selected version
 * (`engineBaseVersionId` from builder meta), else preferred lifecycle version, else latest.
 *
 * BY-DESIGN fall-through (review round 2, fix 9 — verified, kept): an explicit
 * `engineBaseVersionId` whose row exists but whose `files_json` is empty or
 * unparsable falls through to preferred/latest, exactly like an id that does
 * not belong to the chat. That is the documented "canonical follow-up base"
 * contract — an unusable explicit base must not leave the generation with NO
 * file context (P19), and the 5-2 stale-base 409 in the stream route guards
 * real base divergence separately. Consequence for F3: `previousFiles` (and
 * thus version-presence evidence + the F3 capability-scope) then reflect the
 * PREFERRED version rather than the pinned-but-corrupt one. Acceptable: an
 * empty-files version has no honest evidence of its own, and the readiness
 * gate resolves its version through the same explicit→preferred chain, so
 * gate and generation agree on the base they inspected.
 *
 * Env keys are taken from the same resolved row as `files`. A failed newer
 * "latest" version must not leak its `selected_dossier_env_keys` into a
 * follow-up that is building on an older/selected base.
 */
export async function resolveFollowUpPreviousBase(
  chatId: string,
  engineBaseVersionId?: string | null,
): Promise<FollowUpPreviousBase> {
  const id = typeof engineBaseVersionId === "string" ? engineBaseVersionId.trim() : "";
  if (id) {
    const version = await getVersionById(id);
    // A reference-only version is never the base, also when the customer has
    // it selected: the build then stands on the preferred or latest version.
    if (version && version.chat_id === chatId && !isReferenceOnlyVersion(version)) {
      const parsed = parseStoredVersionFiles(version.files_json, {
        versionId: version.id,
        chatId: version.chat_id,
      });
      if (parsed && parsed.length > 0) {
        // P19 ingress 2: explicit `engineBaseVersionId` from client meta was
        // honoured. Wrapped in try/catch so telemetry can never break codegen.
        // Double-counter is intentional: `followup_base_resolved` gives a
        // single-line dashboard view, the typed counter gives per-branch detail.
        try {
          incIngressEvent("followup_base_resolved", { reason: "explicit" });
          incIngressEvent("followup_base_explicit");
        } catch {}
        try {
          devLogAppend("latest", {
            type: "version-manager.followup-base",
            chatId,
            branch: "explicit",
            versionId: version.id,
          });
        } catch {}
        const files = await applyKnownImageHealsToVersionFiles({
          chatId,
          version,
          files: parsed,
          branch: "explicit",
        });
        return {
          files,
          versionId: version.id,
          filesRevision: version.files_revision,
          selectedDossierEnvKeys: readSelectedDossierEnvKeys(version),
        };
      }
    }
  }
  const preferred = await getPreferredVersion(chatId);
  const version = preferred ?? (await getLatestVersion(chatId));
  const branch: "preferred" | "latest" = preferred ? "preferred" : "latest";
  try {
    incIngressEvent("followup_base_resolved", { reason: branch });
    incIngressEvent(
      branch === "preferred" ? "followup_base_preferred" : "followup_base_latest",
    );
  } catch {}
  try {
    devLogAppend("latest", {
      type: "version-manager.followup-base",
      chatId,
      branch,
      versionId: version?.id ?? null,
    });
  } catch {}
  if (!version?.files_json || isReferenceOnlyVersion(version)) return emptyFollowUpBase();
  const parsed = parseStoredVersionFiles(version.files_json, {
    versionId: version.id,
    chatId: version.chat_id,
  });
  if (!parsed || parsed.length === 0) return emptyFollowUpBase();
  const files = await applyKnownImageHealsToVersionFiles({
    chatId,
    version,
    files: parsed,
    branch,
  });
  return {
    files,
    versionId: version.id,
    filesRevision: version.files_revision,
    selectedDossierEnvKeys: readSelectedDossierEnvKeys(version),
  };
}

export async function resolveFollowUpPreviousFiles(
  chatId: string,
  engineBaseVersionId?: string | null,
): Promise<CodeFile[]> {
  return (await resolveFollowUpPreviousBase(chatId, engineBaseVersionId)).files;
}

/**
 * Bugbot HIGH+MEDIUM (PR #376): heal the follow-up base IN-MEMORY ONLY.
 * Writing the healed files back to the base version's row via
 * `updateVersionFiles` mutated historical versions (breaking restore) and
 * cleared `repaired_files_json`/`repair_available_at`/`preview_url` as a side
 * effect of the write. The healed content still reaches persistence naturally:
 * it feeds the follow-up prompt context and merge base, and the finalize
 * fast-path re-applies the same map before the NEXT version is saved.
 */
async function applyKnownImageHealsToVersionFiles(params: {
  chatId: string;
  version: Version;
  files: CodeFile[];
  branch: "explicit" | "preferred" | "latest";
}): Promise<CodeFile[]> {
  let replacements: Record<string, string>;
  try {
    replacements = await getKnownBrokenImageReplacements(params.chatId);
  } catch (error) {
    console.warn("[version-manager] Failed to read known image replacements:", error);
    return params.files;
  }
  const result = applyKnownImageReplacementsToFiles(params.files, replacements);
  if (result.replacedCount === 0) return params.files;

  try {
    devLogAppend("latest", {
      type: "version-manager.known-image-heal",
      chatId: params.chatId,
      versionId: params.version.id,
      branch: params.branch,
      replacedCount: result.replacedCount,
    });
  } catch {}
  return result.files;
}
