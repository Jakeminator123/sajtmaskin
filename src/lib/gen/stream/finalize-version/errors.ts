/**
 * Custom error classes thrown by the finalize-version pipeline.
 *
 * Split out of `finalize-version.ts` (OMTAG-03 wave-rest) — no behavior
 * change.
 */

export class EmptyGenerationError extends Error {
  readonly chatId: string;
  readonly scaffoldId: string | null;

  constructor(chatId: string, scaffoldId: string | null) {
    super("Generation produced no code output");
    this.name = "EmptyGenerationError";
    this.chatId = chatId;
    this.scaffoldId = scaffoldId;
  }
}

export class PartialFileOutputError extends Error {
  readonly chatId: string;
  readonly scaffoldId: string | null;
  readonly issues: string[];

  constructor(chatId: string, scaffoldId: string | null, issues: string[]) {
    super("Generation produced partial file output");
    this.name = "PartialFileOutputError";
    this.chatId = chatId;
    this.scaffoldId = scaffoldId;
    this.issues = issues;
  }
}

export class CustomerFormReplacementScopeError extends Error {
  constructor() {
    super("Jag kunde inte avgränsa kontaktformuläret så att övrigt innehåll bevarades. Ingen ny version sparades.");
    this.name = "CustomerFormReplacementScopeError";
  }
}

/**
 * The merge guards reverted every file of a follow-up, so the version would
 * be a copy of its base. Ägarbeslut 2026-12-10: no new version and no charge
 * (neither credits nor the campaign's free turn). Finalize has saved only the
 * assistant's receipt (`messageId`); the stream ends without a version.
 */
export class ChangeNotAppliedError extends Error {
  readonly chatId: string;
  readonly messageId: string;
  /** Owner-facing reason from `describeRevertedChange`. */
  readonly reason: string;
  /** The receipt suffix the persisted message already carries. */
  readonly turnSummary: string | null;
  /** The version the follow-up started from, which stays current. */
  readonly baseVersionId: string | null;

  constructor(input: {
    chatId: string;
    messageId: string;
    reason: string;
    turnSummary: string | null;
    baseVersionId: string | null;
  }) {
    super("The guards reverted the whole change; no version was created");
    this.name = "ChangeNotAppliedError";
    this.chatId = input.chatId;
    this.messageId = input.messageId;
    this.reason = input.reason;
    this.turnSummary = input.turnSummary;
    this.baseVersionId = input.baseVersionId;
  }
}
