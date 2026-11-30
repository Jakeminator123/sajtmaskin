/**
 * Chat-side "Backa" / undo request. Version History already restores via the
 * versions API; typing "backa" in the composer used to start a new generation
 * that changed nothing useful (Johan chat 92c84c88). Match only short,
 * unambiguous restore asks — longer prompts with "backa" as a verb about the
 * site ("backa färgerna till blått") must still generate.
 */

const RESTORE_CHAT_RE =
  /^(?:backa|ångra|undo|restore(?:\s+previous)?|gå\s+tillbaka|ta\s+tillbaka(?:\s+senaste)?(?:\s+version(?:en)?)?|förra\s+version(?:en)?)[.!?]*$/iu;

export function isVersionRestoreChatRequest(message: string): boolean {
  const trimmed = message.trim();
  if (!trimmed || trimmed.length > 48) return false;
  return RESTORE_CHAT_RE.test(trimmed);
}
