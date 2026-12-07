/**
 * Limit when the existing Deep Brief call is asked to assess content scope.
 * About 80 words (H09): a realistic two-sentence trade order is 40-50 words and
 * still leaves its content open. Bump `BRIEF_EXPANSION_VERSION` with this value.
 */
export const SHORT_BRIEF_MAX_WORDS = 80;

export function isShortBriefInput(text: string): boolean {
  const count = text.normalize("NFC").match(/[\p{L}\p{N}]+(?:[-'’][\p{L}\p{N}]+)*/gu)?.length ?? 0;
  return count > 0 && count <= SHORT_BRIEF_MAX_WORDS;
}
