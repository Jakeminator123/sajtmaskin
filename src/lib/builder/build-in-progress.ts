/**
 * The chat lock's answer to a writer while a build runs in the chat: 409 with
 * `generation_in_progress` (`chatGenerationLockFailureResponse("held")` behind
 * `withChatWriteLock`). Nothing was saved. One client check and one calm
 * Swedish text for the writer surfaces (restore, F3, in-place file save), so
 * none of them shows the bare token.
 */
export function isBuildInProgressAnswer(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  const { reason, error } = payload as { reason?: unknown; error?: unknown };
  return reason === "generation_in_progress" || error === "generation_in_progress";
}

export const WRITE_WAITS_FOR_BUILD_MESSAGE =
  "Byggaren arbetar just nu, så inget ändrades. Försök igen när bygget är klart.";
