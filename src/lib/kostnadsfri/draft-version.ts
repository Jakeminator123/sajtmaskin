/**
 * Märket på utkastets version i en chatt som startas från Alinas frågor
 * (ägarbeslut 2026-12-08). En sådan version är en referens för utseendet och
 * aldrig bas för en uppföljning (`resolveFollowUpPreviousBase`): bygget som
 * följer körs som chattens första kodgenerering, med brief, scaffold och
 * variant. Chatten är inte heller ett importerat repo (`imported_repo`).
 *
 * Client-safe: no imports.
 */
export const KOSTNADSFRI_DRAFT_EDIT_KIND = "kostnadsfri_draft";

/**
 * A repair or an integration build needs a built version to stand on. Shown
 * when one of them is asked for while the draft is all the chat has, or is
 * the version the request points at. `reason` tells the builder that the
 * request was refused for good (`isDefiniteBuildRejection`).
 */
export const KOSTNADSFRI_DRAFT_NEEDS_BUILD = {
  error: "draft_needs_first_build",
  reason: "draft_needs_first_build",
  message: "Utkastet är en förlaga och kan inte repareras eller få integrationer. Be först om en första version av sajten.",
} as const;
