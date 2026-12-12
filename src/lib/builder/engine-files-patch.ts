import { engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import { isAffirmativeEnvValue, sanitizeEnvString } from "@/lib/env-affirmative";
import { isBuildInProgressAnswer } from "@/lib/builder/build-in-progress";

/**
 * Fast Edit Lane (client). Default OFF — opt-in via
 * `NEXT_PUBLIC_SAJTMASKIN_QUICK_EDIT`. When on, exact file edits from the code
 * view / file tree / inspector create a minor version and patch the live
 * preview VM without a full rebuild. When off, `patchEngineChatFile` keeps
 * today's in-place `PATCH /files` behaviour (mutates the current version).
 */
export function isQuickEditEnabled(): boolean {
  const raw = sanitizeEnvString(process.env.NEXT_PUBLIC_SAJTMASKIN_QUICK_EDIT)?.toLowerCase();
  return raw ? isAffirmativeEnvValue(raw) : false;
}

export const QUICK_EDIT_PREVIEW_WARNING =
  "Ändringen är sparad, men förhandsvisningen kunde inte starta.";

export type QuickEditClientOp =
  | { kind: "replace_content"; path: string; content: string }
  | { kind: "replace_text"; path: string; find: string; replace: string; occurrence?: number }
  | { kind: "delete_file"; path: string }
  /** Inspektorns "ta bort element": AST-borttagning av en komplett JSX-nod. */
  | { kind: "delete_jsx_node"; path: string; lineNumber: number; tagName: string };

export type QuickEditClientResult =
  | {
      ok: true;
      versionId: string;
      filesRevision?: string | null;
      baseFilesRevision?: string | null;
      changedFiles: string[];
      previewUrl: string | null;
      previewSessionId: string | null;
      lifecycleToken: string | null;
      previewMode: string | null;
      /** Source was saved; retry preview only, never re-apply the edit. */
      previewError?: string;
    }
  | { ok: false; error: string; reason?: string; retryable?: boolean; baseFilesRevision?: string | null; uncertain?: boolean };

/**
 * Shared Fast Edit Lane entrypoint. Both prompt-free tool surfaces (code view,
 * file tree, inspector inline edits) go through this single client so there is
 * exactly one patch engine.
 */
export async function quickEditChatFiles(params: {
  chatId: string;
  baseVersionId?: string;
  baseFilesRevision?: string | null;
  engineLatestKnownVersionId?: string;
  ops: QuickEditClientOp[];
  summary?: string;
  /**
   * Set to `false` only for content a PERSON typed (the code view's save
   * button): the server otherwise refuses an op set that leaves a file with
   * more syntax errors than it had, and a half-finished manual edit must still
   * be savable. Machine-authored ops leave this on.
   */
  guardSyntax?: boolean;
  /** Alinas `apply_quick_edit` (B9): servern prövar då registrets gata. */
  origin?: "agent";
}): Promise<QuickEditClientResult> {
  const { chatId, baseVersionId, baseFilesRevision, engineLatestKnownVersionId, ops, summary, guardSyntax, origin } =
    params;
  try {
    const response = await fetch(`${engineChatBaseUrl(chatId)}/quick-edit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(baseVersionId ? { baseVersionId } : {}),
        ...(baseFilesRevision !== undefined ? { baseFilesRevision } : {}),
        ...(engineLatestKnownVersionId ? { engineLatestKnownVersionId } : {}),
        ...(summary ? { summary } : {}),
        ...(guardSyntax === false ? { guardSyntax: false } : {}),
        ...(origin ? { origin } : {}),
        ops,
      }),
    });
    const data = (await response.json().catch(() => null)) as
      | {
          ok?: boolean;
          versionId?: string;
          filesRevision?: string | null;
          changedFiles?: string[];
          previewUrl?: string | null;
          previewSessionId?: string | null;
          lifecycleToken?: string | null;
          previewMode?: string | null;
          previewError?: unknown;
          error?: string;
          reason?: string;
          retryable?: boolean;
          baseFilesRevision?: string | null;
        }
      | null;
    if (!response.ok || !data?.ok || !data.versionId) {
      return {
        ok: false,
        error: data?.error || `HTTP ${response.status}`,
        reason: data?.reason,
        ...((response.ok && !data?.reason || response.status >= 500 && !data?.retryable) ? { uncertain: true } : {}),
        ...(data?.retryable ? { retryable: true } : {}),
        ...(data?.baseFilesRevision !== undefined ? { baseFilesRevision: data.baseFilesRevision } : {}),
      };
    }
    return {
      ok: true,
      versionId: data.versionId,
      ...(data.filesRevision !== undefined ? { filesRevision: data.filesRevision } : {}),
      ...(data.baseFilesRevision !== undefined ? { baseFilesRevision: data.baseFilesRevision } : {}),
      changedFiles: Array.isArray(data.changedFiles) ? data.changedFiles : [],
      previewUrl: data.previewUrl ?? null,
      previewSessionId: data.previewSessionId ?? null,
      lifecycleToken: data.lifecycleToken ?? null,
      previewMode: data.previewMode ?? null,
      ...(typeof data.previewError === "string" && data.previewError.trim()
        ? { previewError: data.previewError }
        : {}),
    };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : "Nätverksfel vid snabbredigering",
      uncertain: true,
    };
  }
}

export type PatchEngineChatFileResult =
  | {
      ok: true;
      /** New minor version id when the Fast Edit Lane created one; absent for in-place saves. */
      versionId?: string;
      previewUrl?: string | null;
      previewSessionId?: string | null;
      lifecycleToken?: string | null;
      previewMode?: string | null;
      previewError?: string;
    }
  | { ok: false; error: string };

/**
 * Map a hard Fast Edit Lane failure to a user-facing message. The server
 * returns the optimistic-concurrency 409 as the bare token
 * `stale_base_version` (no readable sentence); every other decline already
 * carries a human-readable `error` from the quick-edit engine.
 *
 * Exported so other quick-edit callers (OpenClaws `apply_quick_edit`-kort)
 * shares exactly one Swedish translation of the hard failure tokens.
 */
export function describeQuickEditHardError(result: { error: string; reason?: string }): string {
  if (result.reason === "integrations_base" || result.error === "integrations_base") {
    return "Den här versionen har integrationer. Be om ändringen i byggchatten så att den verifieras före publicering.";
  }
  if (result.reason === "stale_base_revision" || result.error === "stale_base_revision") {
    return "Filerna i basversionen ändrades. Be Alina om ett nytt förslag för den aktuella versionen.";
  }
  if (result.error === "stale_base_version") {
    return "En nyare version finns redan. Ladda om för att fortsätta från den senaste versionen.";
  }
  if (result.reason === "generation_in_progress" || result.error === "generation_in_progress") {
    return QUICK_EDIT_BUILD_IN_PROGRESS_MESSAGE;
  }
  // /quick-edit carries the token in `reason` ("base_busy") — `error` is the
  // English sentence (Bugbot on #507: matching on `error` never fired).
  if (result.reason === "base_busy" || result.error === "base_busy") {
    return VERSION_BUSY_USER_MESSAGE;
  }
  if (result.reason === "lease_unavailable" || result.error === "lease_unavailable") {
    return VERSION_LEASE_UNAVAILABLE_USER_MESSAGE;
  }
  if (result.reason === "binary_file") {
    return "Bilder och andra binärfiler kan inte skrivas över med text. Byt bild genom att ändra bildens src eller ladda upp en ny bild; en bild som ska bort kan tas bort som fil.";
  }
  return result.error;
}

/**
 * A build is running in the chat (client: the builder is busy; server: the 409
 * `generation_in_progress` from the chat lock). The edit is not sent then: the
 * build saves its version from its old base and would drop it. The edit is
 * bound to the old version, so the same edit cannot simply be sent again once
 * the build has made a new one: the copy promises no automatic retry.
 */
export const QUICK_EDIT_BUILD_IN_PROGRESS_MESSAGE =
  "Byggaren arbetar just nu, så ändringen sparades inte. Gör om den när bygget är klart.";

/** Alinas card: she has to see the build's new version before she proposes the edit again. */
export const AGENT_QUICK_EDIT_BUILD_IN_PROGRESS_MESSAGE =
  "Byggaren arbetar just nu och gör en ny version, så ändringen sparades inte. Alina behöver se den nya versionen först: be henne om ändringen igen när bygget är klart.";

/**
 * Swedish user-copy for the retryable verify/repair lock (409 `version_busy`
 * from the files_json lease guard, `base_busy` from the quick-edit lane).
 * Nothing is lost — the local draft stays dirty; saving again after the
 * verification finishes succeeds.
 */
const VERSION_BUSY_USER_MESSAGE =
  "Versionen verifieras just nu — dina ändringar finns kvar lokalt. Vänta en stund och spara igen.";

const VERSION_LEASE_UNAVAILABLE_USER_MESSAGE =
  "Versionlåset kunde inte bevisas just nu — dina ändringar finns kvar lokalt. Vänta en stund och spara igen.";

/**
 * Save a single file's full content. When the Fast Edit Lane flag is on this
 * creates a minor version and patches the live preview (returns the new
 * `versionId` + preview metadata so the caller can stay no-restart).
 *
 * Fallback to the legacy in-place `PATCH /files` (which mutates the current
 * version) happens ONLY when the lane is disabled or when the quick edit
 * legitimately declined because the base is an F3/integrations version
 * (`integrations_base`). Every other quick-edit failure — unsafe_path,
 * ambiguous_match, no_match, file_not_found, no_base_files, no_change, a host
 * error, the 409 `stale_base_version`, or a network error — is surfaced as a
 * hard error so we never silently mutate the current version and break the
 * immutable-minor-version contract.
 */
export async function patchEngineChatFile(params: {
  chatId: string;
  versionId: string;
  fileName: string;
  content: string;
  /**
   * Client's notion of the newest version for this chat, forwarded to the Fast
   * Edit Lane so the server's stale-base 409 guard can fire (mirrors the
   * follow-up stream's `engineLatestKnownVersionId`). The preview panel only has
   * the active/base version in scope — not the builder's full version list
   * (`derived.latestVersionId`) — so callers pass the version they are editing.
   * That still lets the guard reject when another writer advanced the chat head
   * past this base; the trade-off vs. the stream is that deliberately editing a
   * selected older version from the code view now also re-syncs instead of
   * forking history.
   */
  engineLatestKnownVersionId?: string;
  /**
   * Forwarded to `quickEditChatFiles`. Pass `false` ONLY for content a PERSON
   * typed (the code view's save button) — machine-authored callers (undo/redo,
   * composer drop) must leave this unset so the server's syntax guard stays on.
   */
  guardSyntax?: boolean;
}): Promise<PatchEngineChatFileResult> {
  const { chatId, versionId, fileName, content, engineLatestKnownVersionId, guardSyntax } =
    params;

  if (isQuickEditEnabled()) {
    const result = await quickEditChatFiles({
      chatId,
      baseVersionId: versionId,
      engineLatestKnownVersionId,
      ops: [{ kind: "replace_content", path: fileName, content }],
      guardSyntax,
    });
    if (result.ok) {
      return {
        ok: true,
        versionId: result.versionId,
        previewUrl: result.previewUrl,
        previewSessionId: result.previewSessionId,
        lifecycleToken: result.lifecycleToken,
        previewMode: result.previewMode,
        ...(result.previewError ? { previewError: result.previewError } : {}),
      };
    }
    // Only an F3/integrations base is a legitimate reason to fall through to the
    // in-place save; every other decline is a hard error returned to the caller.
    if (result.reason !== "integrations_base") {
      return { ok: false, error: describeQuickEditHardError(result) };
    }
  }

  try {
    const response = await fetch(`${engineChatBaseUrl(chatId)}/files`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        versionId,
        fileName,
        content,
      }),
    });
    const data = (await response.json().catch(() => null)) as {
      error?: string;
      code?: string;
    } | null;
    if (!response.ok) {
      // The files_json lease guard answers 409 `version_busy` while a
      // verify/repair job holds the version — translate to honest Swedish
      // copy instead of the server's raw English sentence.
      if (data?.code === "version_busy") {
        return { ok: false, error: VERSION_BUSY_USER_MESSAGE };
      }
      // A build runs in the chat (409 `generation_in_progress` from the chat
      // lock): same text as the Fast Edit Lane's refusal above.
      if (isBuildInProgressAnswer(data)) {
        return { ok: false, error: QUICK_EDIT_BUILD_IN_PROGRESS_MESSAGE };
      }
      return { ok: false, error: data?.error || `HTTP ${response.status}` };
    }
    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : "Nätverksfel vid spar",
    };
  }
}
