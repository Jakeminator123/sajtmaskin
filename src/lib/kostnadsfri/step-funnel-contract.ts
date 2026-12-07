/**
 * Read model for the direct-link funnel (mail with a `/q` link -> Alina ->
 * builder). Client-safe: types and constants only. The server builds it in
 * `src/lib/db/services/kostnadsfri-step-stats.ts`; the admin renders it.
 */
import type { KostnadsfriStepEvent } from "./analytics-paths";

/** Funnel order for the direct-link cohort (M4). The UI renders rows in exactly this order. */
export const KOSTNADSFRI_FUNNEL_STEPS = [
  "accepted",        // cohort size: accepted first mails in the period that carried a /q direct link
  "opened",          // distinct cohort mail ids with an `alina` row (can be inflated by link scanners that run JS)
  "answered",        // distinct cohort mail ids with at least one `fragaN-besvarad` row (answers are written together with `bygge`, so this is a subset of pressedBuild)
  "pressedBuild",    // distinct cohort mail ids with a `bygge` row
  "buildStarted",    // distinct cohort mail ids with a `byggstart` row (the start was consumed once by the builder)
  "firstBuildDone",  // cohort mails with a `byggstart` row whose invitation has quickBuilder.completedEdits >= 1 and is attributed to that mail
  "changedAgain",    // the same, with completedEdits >= 2
  "accountSaved",    // the same `byggstart` row and attribution, and the campaign account was saved (users.provider = 'kostnadsfri_claimed')
] as const;
export type KostnadsfriFunnelStep = (typeof KOSTNADSFRI_FUNNEL_STEPS)[number];

export type KostnadsfriFunnelVariant = "all" | "text" | "animated";

export type KostnadsfriFunnelQuestion = {
  position: 1 | 2 | 3;
  /** Distinct cohort mail ids with `fraga<position>-besvarad`. */
  answered: number;
  /** Distinct cohort mail ids with `fraga<position>-hoppad`. */
  skipped: number;
};

export type KostnadsfriFunnelGroup = {
  /** "all" is the union of text and animated. The cohort mail's variant comes from kostnadsfri_mail_events.variant. */
  variant: KostnadsfriFunnelVariant;
  /** null only when the source of that one number could not be read (today: accountSaved when the users read failed). Never a fake 0. */
  counts: Record<KostnadsfriFunnelStep, number | null>;
  /** Cohort mails whose invitation's quickBuilder facts are unknown (map value null or missing). When > 0, firstBuildDone, changedAgain and accountSaved are lower bounds. */
  buildFactsUnknown: number;
  /** Cohort mails with an attributed build (completedEdits >= 1) but no `byggstart` row: built through the older flow before the step rows existed. Not part of firstBuildDone, changedAgain or accountSaved. */
  builtWithoutSteps: number;
  /** Always exactly three entries, positions 1, 2, 3 in that order. */
  questions: [KostnadsfriFunnelQuestion, KostnadsfriFunnelQuestion, KostnadsfriFunnelQuestion];
};

export type KostnadsfriStepFunnel = {
  /** false when the step rows or the cohort mails could not be read: then groups = [], outsideCohort = null, unlinked = null. */
  available: boolean;
  /** false when the step read hit its group cap (the numbers are then a lower bound). Always false when available is false. */
  complete: boolean;
  /** The period in days, the same as the admin's `days`. The cohort is mails with smtp_accepted_at inside it, and step rows are read from the same start. */
  windowDays: number;
  checkedAt: string; // ISO
  /** When available: exactly three groups, in the order ["all", "text", "animated"], including zero groups. */
  groups: KostnadsfriFunnelGroup[];
  /** Per step event: distinct VERIFIED mail ids that reached the step but are not in the cohort (follow-up mail, accepted before the period, or no direct link). All 9 keys are present, with zeros. */
  outsideCohort: Record<KostnadsfriStepEvent, number> | null;
  /** Per step event: distinct invitations (slugs) with a row for the step that has NO verified mail id ("utan mejlkoppling"). All 9 keys are present, with zeros. */
  unlinked: Record<KostnadsfriStepEvent, number> | null;
};
