import type { CodeFile } from "@/lib/gen/parser";
import {
  acquireVersionLease,
  addAssistantMessageAndCreateDraftVersion,
  releaseVersionLease,
  updateVersionPreviewUrl,
  type Version,
} from "@/lib/db/chat-repository-pg";
import { warnLog } from "@/lib/utils/debug";
import {
  startPreviewSession,
  tryPatchPreviewSession,
} from "@/lib/gen/preview/preview-session";
import { withChatWriteLock } from "@/lib/gen/stream/generation-lock";
import { isStructuralQuickEditPath } from "./guards";
import { applyQuickEdits } from "./apply";
import { quickEditDesignPlanProjection } from "./design-plan";
import { QuickEditBaseChangedError, type QuickEditFailureReason, type QuickEditOp } from "./types";

export type QuickEditPreviewMode = "patched" | "restarted" | "booted" | "recreated" | "resumed";

export type RunQuickEditResult =
  | {
      ok: true;
      versionId: string;
      filesRevision: string | null;
      messageId: string;
      changedPaths: string[];
      structuralChange: boolean;
      previewUrl: string | null;
      previewSessionId: string | null;
      lifecycleToken: string | null;
      previewMode: QuickEditPreviewMode | null;
      previewError: string | null;
    }
  | {
      ok: false;
      reason: QuickEditFailureReason;
      message: string;
    };

function summarizeChange(changedPaths: string[], explicit?: string): string {
  if (explicit && explicit.trim()) return explicit.trim();
  if (changedPaths.length === 1) {
    return `Direktändring: ${changedPaths[0]} uppdaterad.`;
  }
  return `Direktändring: ${changedPaths.length} filer uppdaterade.`;
}

/**
 * Fast Edit Lane core: apply deterministic edits to a base version, persist a
 * new minor (quick_edit) version, and push the change to the live preview as a
 * partial patch (no restart when possible), falling back to a full preview
 * (re)start when the patch lane is off or there is no live session.
 *
 * No LLM. No scaffold rebuild. The new version is immutable; the parent is the
 * major version (a quick_edit base resolves to its own parent so all minors of
 * a major are grouped together).
 *
 * The only verification in this lane is `applyQuickEdits`' syntax gate
 * (`guardSyntax`) — nothing downstream re-checks a quick edit before it hits
 * the preview VM.
 */
export async function runQuickEdit(params: {
  chatId: string;
  baseVersion: Version;
  baseFiles: CodeFile[];
  baseFilesRevision: string | null;
  requirePreferredBase?: boolean;
  ops: QuickEditOp[];
  appProjectId: string | null;
  summary?: string;
  /** See `QuickEditApplyOptions.guardSyntax`. Defaults to on. */
  guardSyntax?: boolean;
  /**
   * G6, F5 on #2254: the customer's own edit (the quick-edit route), so the
   * new version gets its own record of a customer save. The site-effects
   * toggle is our change and leaves it out.
   */
  customerFiles?: boolean;
}): Promise<RunQuickEditResult> {
  const { baseVersion } = params;

  // F3 (integrations) versions go through server verification before they can be
  // a deploy target. A quick edit never schedules that, so a quick_edit row on an
  // integrations base would sit "Verifierar" until the readiness watchdog fails
  // it. Decline here so the caller falls back to the normal flow (in-place save /
  // full generation) which keeps F3 verification semantics intact.
  if (baseVersion.lifecycle_stage === "integrations") {
    return {
      ok: false,
      reason: "integrations_base",
      message: "Quick edit is not supported on an F3/integrations version.",
    };
  }

  const applied = applyQuickEdits(params.baseFiles, params.ops, {
    guardSyntax: params.guardSyntax,
  });
  if (!applied.ok) {
    return { ok: false, reason: applied.reason, message: applied.message };
  }
  const projectDesignPlan = quickEditDesignPlanProjection(params.baseFiles, applied.files, applied.changedPaths);

  const parentVersionId =
    baseVersion.edit_kind === "quick_edit" && baseVersion.parent_version_id
      ? baseVersion.parent_version_id
      : baseVersion.id;
  // Integrations bases are declined above, so a quick-edit child is always a
  // design-stage minor version.
  const lifecycleStage: "design" | "integrations" = "design";
  // Dossier-env rehydrering: a quick edit changes files, never the dossier
  // selection, so the minor inherits the base version's persisted env keys.
  // Without this, the fallback preview (re)start below would rebuild
  // `.env.local` without the F2 mock-seed and demo mode would silently vanish.
  const selectedDossierEnvKeys =
    Array.isArray(baseVersion.selected_dossier_env_keys) &&
    baseVersion.selected_dossier_env_keys.length > 0
      ? baseVersion.selected_dossier_env_keys
      : null;

  // M#qe1 + L4: take the per-version lease on the BASE version around the
  // persist, so a minor is never created from a base that a concurrent
  // server-verify / repair job is mutating. An owned lease → decline
  // retryable (`base_busy`). A lease-infra error (missing table, DB hiccup)
  // must NOT continue unlocked — `runId` would be absent and the persist
  // would race the verify/repair job.
  let leaseRunId: string | null = null;
  try {
    const lease = await acquireVersionLease(baseVersion.id, "quick_edit");
    if (!lease) {
      return {
        ok: false,
        reason: "base_busy",
        message:
          "Base version is busy (a verify/repair job holds the lock). Try again shortly.",
      };
    }
    leaseRunId = lease.runId;
  } catch (err) {
    warnLog("engine", "[quick-edit] version lease acquire failed; aborting (fail-closed)", {
      chatId: params.chatId,
      baseVersionId: baseVersion.id,
      error: err instanceof Error ? err.message : String(err),
    });
    return {
      ok: false,
      reason: "lease_unavailable",
      message: "Version lease unavailable (database error). Try again shortly.",
    };
  }

  let persisted: Awaited<ReturnType<typeof addAssistantMessageAndCreateDraftVersion>>;
  const filesJson = JSON.stringify(applied.files);
  try {
    // Same gate as every writer that is not a build: a build running in this
    // chat saves its version from its old base and would drop this edit. The
    // chat lock is held around the save only, never the preview work below.
    const saved = await withChatWriteLock(params.chatId, () => addAssistantMessageAndCreateDraftVersion(
      params.chatId,
      summarizeChange(applied.changedPaths, params.summary),
      filesJson,
      {
        editKind: "quick_edit",
        ...(params.customerFiles === true && { customerFiles: true }),
        parentVersionId,
        sourceVersionId: baseVersion.id,
        sourceFilesRevision: params.baseFilesRevision,
        ...(projectDesignPlan && { projectQuickEditDesignPlan: projectDesignPlan }),
        ...(params.requirePreferredBase ? { requirePreferredQuickEditBase: true } : {}),
        lifecycleStage,
        selectedDossierEnvKeys,
      },
    ));
    if (saved.status === "held") {
      return {
        ok: false,
        reason: "generation_in_progress",
        message: "A build is running in this chat. Nothing was saved.",
      };
    }
    persisted = saved.value;
  } catch (error) {
    if (!(error instanceof QuickEditBaseChangedError)) throw error;
    return { ok: false, reason: error.reason, message: error.reason };
  } finally {
    if (leaseRunId) {
      await releaseVersionLease(baseVersion.id, leaseRunId).catch((err) => {
        warnLog("engine", "[quick-edit] version lease release failed", {
          chatId: params.chatId,
          baseVersionId: baseVersion.id,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
  }

  const newVersionId = persisted.version.id;
  const structuralChange = applied.changedPaths.some(isStructuralQuickEditPath);

  const changedFiles: Record<string, string> = {};
  const contentByPath = new Map(applied.files.map((f) => [f.path, f.content]));
  for (const changedPath of applied.changedPaths) {
    const content = contentByPath.get(changedPath);
    if (typeof content === "string") {
      changedFiles[changedPath] = content;
    }
  }

  let previewUrl: string | null = null;
  let previewSessionId: string | null = null;
  let lifecycleToken: string | null = null;
  let previewMode: QuickEditPreviewMode | null = null;
  let previewError: string | null = null;

  try {
    // Deleted paths (page "−") are expressed to the patch lane via `removedPaths`
    // so the live preview drops the route's file(s) — union-merge never deletes,
    // so without this a removed page would linger. When the patch lane is off or
    // there is no live session, the full (re)start below materializes the exact
    // post-delete file set from `applied.files`, which is also correct.
    const patch = await tryPatchPreviewSession({
      chatId: params.chatId,
      versionId: newVersionId,
      filesRevision: persisted.version.files_revision,
      expectedBaseVersionId: baseVersion.id,
      targetFiles: applied.files,
      changedFiles,
      removedPaths: applied.removedPaths.length > 0 ? applied.removedPaths : undefined,
    });

    if (patch.ok) {
      previewUrl = patch.previewUrl;
      previewSessionId = patch.previewSessionId;
      lifecycleToken = patch.lifecycleToken;
      previewMode = patch.patchMode;
    } else {
      // Patch lane disabled or no live session to patch — (re)create a full
      // preview for the new version so the user still sees the change.
      const started = await startPreviewSession(applied.files, {
        chatId: params.chatId,
        appProjectId: params.appProjectId,
        versionIdForSession: newVersionId,
        filesRevisionForSession: persisted.version.files_revision,
        lifecycleStage,
        // Inherited from the base version so the rebuilt `.env.local` keeps the
        // F2 dossier mock-seed (demo mode) the first boot had.
        selectedDossierEnvKeys: selectedDossierEnvKeys ?? undefined,
        skipRepair: true,
        skipProjectScaffold: true,
      });
      if (started.ok) {
        previewUrl = started.result.previewUrl;
        previewSessionId = started.result.previewSessionId;
        lifecycleToken = started.result.lifecycleToken;
        previewMode = started.result.startOutcome;
      } else {
        previewError = started.error.message;
      }
    }
  } catch (error) {
    // The edit was already committed. A preview failure cannot undo the save.
    previewError = "Preview update failed after saving the edit";
    warnLog("engine", "[quick-edit] preview update failed after save", {
      chatId: params.chatId,
      versionId: newVersionId,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  if (previewUrl && previewUrl.trim()) {
    // M#qe2: best-effort persist, but never silently — a failed write means a
    // reload loses the preview URL (VM bootstrap recreates it, with a restart).
    await updateVersionPreviewUrl(newVersionId, previewUrl).catch((err) => {
      warnLog("engine", "[quick-edit] Failed to persist previewUrl", {
        chatId: params.chatId,
        versionId: newVersionId,
        previewUrl,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  return {
    ok: true,
    versionId: newVersionId,
    filesRevision: persisted.version.files_revision ?? null,
    messageId: persisted.message.id,
    changedPaths: applied.changedPaths,
    structuralChange,
    previewUrl,
    previewSessionId,
    lifecycleToken,
    previewMode,
    previewError,
  };
}
