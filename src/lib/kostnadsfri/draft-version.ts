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
 * Livscykelns händelser (kriterium B3, 2026-12-12): bara en version utan
 * `edit_kind` och med `message_id` kommer från en AI-generering (samma regel
 * som `add-generation-billing.sql`). Skissen (`kostnadsfri_draft`), importerad
 * HTML (`imported_repo`), en snabbändring (`quick_edit`), en återställd kopia
 * (`restore`) och integrationsbyggets rena filkopia (F3, utan `message_id`,
 * `finalize-design`) är sparade versioner men inga lyckade AI-byggen.
 */
export function isAiGeneratedVersion(version: {
  editKind: string | null | undefined;
  messageId: string | null | undefined;
}): boolean {
  return (version.editKind === null || version.editKind === undefined) &&
    typeof version.messageId === "string" && version.messageId.length > 0;
}

/**
 * A repair or an integration build needs a built version to stand on. Shown
 * when one of them is asked for while the draft is all the chat has, or is
 * the version the request points at. `reason` tells the builder that the
 * request was refused for good (`isDefiniteBuildRejection`).
 */
export const KOSTNADSFRI_DRAFT_NEEDS_BUILD = {
  error: "draft_needs_first_build",
  reason: "draft_needs_first_build",
  message: "Skissen är en förlaga och kan inte repareras eller få integrationer. Be först om en första version av sajten.",
} as const;
