/** Limit when the existing Deep Brief call is asked to assess content scope. */
export const SHORT_BRIEF_MAX_WORDS = 30;

export function isShortBriefInput(text: string): boolean {
  const count = text.normalize("NFC").match(/[\p{L}\p{N}]+(?:[-'’][\p{L}\p{N}]+)*/gu)?.length ?? 0;
  return count > 0 && count <= SHORT_BRIEF_MAX_WORDS;
}
