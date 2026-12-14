import type { Message } from "@/lib/db/chat-repository/types";
import { buildAutoFixPrompt } from "@/lib/hooks/chat/helpers-autofix-prompt";
import { validateFiles } from "@/lib/utils/css-validator";

/**
 * `SM-201` and `SM-215`: the server's own receipt for the builder's
 * automatic autofix (the CSS check after a finished generation,
 * `useBuilderDeployActions.handleGenerationComplete`). The client only asks
 * (`meta.systemAutofix`); the label grants nothing. The server verifies the
 * order itself, like the post-build repair (`post-build-repair.server.ts`):
 * the base is the chat's newest version at the revision the server read, its
 * own CSS check of those files finds errors, and no earlier turn carries a
 * receipt for that version and revision. Then the server writes the repair
 * prompt from its own findings, never from the client's text, and the turn
 * carries the receipt ({@link systemAutofixPart}). Every other autofix (the
 * Fixa button, Alina's `request_repair`, an own client) is the customer's.
 */
export const SYSTEM_AUTOFIX_PART = "sajtmaskin-system-autofix";

/** The client's reason for the automatic CSS autofix, kept for the prompt. */
export const SYSTEM_AUTOFIX_REASON = "css errors";

/** The 409 reason when a turn shaped as the automatic fix cannot be verified. */
export const SYSTEM_AUTOFIX_UNVERIFIED_REASON = "system_autofix_unverified";

/**
 * The 409 body: nothing ran and nothing was charged. The builder settles the
 * turn quietly (`useSendMessage`); the customer can still ask for a repair.
 */
export const SYSTEM_AUTOFIX_UNVERIFIED = {
  error: "Den automatiska rättningen startades inte: versionen har ändrats eller är redan kontrollerad. Inget debiterades.",
  reason: SYSTEM_AUTOFIX_UNVERIFIED_REASON,
} as const;

/** Enough findings for a targeted repair; the files are in the context anyway. */
const MAX_LISTED_ERRORS = 12;
const MAX_ORIGINAL_CHARS = 160;

export type SystemAutofixReceipt = { versionId: string; filesRevision: string };

export type VerifiedSystemAutofix = {
  receipt: SystemAutofixReceipt;
  /** The repair prompt, written from the server's own CSS findings. */
  message: string;
};

/** The receipt on the autofix's user turn: one system autofix per version and revision. */
export function systemAutofixPart(receipt: SystemAutofixReceipt) {
  return { type: SYSTEM_AUTOFIX_PART, versionId: receipt.versionId, filesRevision: receipt.filesRevision };
}

function wasAttempted(messages: readonly Pick<Message, "ui_parts">[], receipt: SystemAutofixReceipt): boolean {
  return messages.some((message) => message.ui_parts?.some((part) => part?.type === SYSTEM_AUTOFIX_PART &&
    part.versionId === receipt.versionId && part.filesRevision === receipt.filesRevision));
}

/** The server's own CSS check: error-severity findings only, as prompt lines. */
export function readSystemAutofixCssErrors(files: ReadonlyArray<{ path: string; content: string }>): string[] {
  const lines: string[] = [];
  for (const result of validateFiles(files.map((file) => ({ name: file.path, content: file.content })))) {
    for (const issue of result.issues) {
      if (issue.severity !== "error") continue;
      const original = issue.original.replace(/\s+/g, " ").trim().slice(0, MAX_ORIGINAL_CHARS);
      lines.push(`[css] ${result.fileName}:${issue.line}:${issue.column} ${issue.type}` +
        `${issue.property ? ` (${issue.property})` : ""}${original ? `: ${original}` : ""}`);
    }
  }
  return lines;
}

/**
 * Verifies the client's claim against what the server read under the chat's
 * lock. Returns null when anything does not hold; the caller then runs
 * nothing and answers 409 ({@link SYSTEM_AUTOFIX_UNVERIFIED}).
 * `messages` must be read after the lock, so a concurrent or earlier attempt
 * is never missed; null (unreadable) never verifies.
 */
export function verifySystemAutofix(input: {
  chatId: string;
  baseVersionId: string | null | undefined;
  latest: { id: string; files_revision: string | null } | undefined;
  base: {
    versionId: string | null;
    filesRevision?: string | null;
    files: ReadonlyArray<{ path: string; content: string }>;
  };
  messages: readonly Pick<Message, "ui_parts">[] | null;
}): VerifiedSystemAutofix | null {
  const { latest, base } = input;
  if (!latest?.files_revision || !input.messages) return null;
  if (input.baseVersionId !== latest.id || base.versionId !== latest.id ||
      base.filesRevision !== latest.files_revision) return null;
  const receipt = { versionId: latest.id, filesRevision: latest.files_revision };
  if (wasAttempted(input.messages, receipt)) return null;
  const errors = readSystemAutofixCssErrors(base.files);
  if (errors.length === 0) return null;
  const listed = errors.length > MAX_LISTED_ERRORS
    ? [...errors.slice(0, MAX_LISTED_ERRORS), `[css] ${errors.length - MAX_LISTED_ERRORS} more of the same kind`]
    : errors;
  return {
    receipt,
    message: buildAutoFixPrompt({
      chatId: input.chatId,
      versionId: latest.id,
      reasons: [SYSTEM_AUTOFIX_REASON],
      repair: { currentVersionErrors: listed },
    }),
  };
}
