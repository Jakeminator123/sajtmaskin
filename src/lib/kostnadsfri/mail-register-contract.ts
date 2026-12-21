import { z } from "zod/v4";
import { KOSTNADSFRI_STEP_EVENTS } from "./analytics-paths";

export const KOSTNADSFRI_MAIL_SOURCE_TEXT = "render-mail-flow:text";
export const KOSTNADSFRI_MAIL_SOURCE_ANIMATED = "render-mail-flow:animated";

export type KostnadsfriMailType = "text" | "animated" | "unregistered";
export type KostnadsfriGenerationState =
  | "unknown"
  | "not-started"
  | "in-progress"
  | "succeeded"
  | "failed";

export type KostnadsfriGeneration = {
  state: KostnadsfriGenerationState;
  completedAt: string | null;
  siteId: string | null;
};

export const UNKNOWN_KOSTNADSFRI_GENERATION: KostnadsfriGeneration = {
  state: "unknown",
  completedAt: null,
  siteId: null,
};

export function mailTypeFromSource(source: unknown): KostnadsfriMailType {
  if (source === KOSTNADSFRI_MAIL_SOURCE_TEXT) return "text";
  if (source === KOSTNADSFRI_MAIL_SOURCE_ANIMATED) return "animated";
  return "unregistered";
}
const generationSchema = z
  .object({
    state: z.enum(["unknown", "not-started", "in-progress", "succeeded", "failed"]),
    completedAt: z.string().datetime({ offset: true }).nullable(),
    siteId: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/).nullable(),
  })
  .refine(
    (value) =>
      value.state === "succeeded" ? value.completedAt !== null : value.completedAt === null,
    { message: "completedAt is only valid for succeeded generation" },
  );

/**
 * External readers must degrade malformed or legacy generation data to
 * `unknown` without discarding an otherwise valid send-register row.
 */
export function normalizeKostnadsfriGeneration(value: unknown): KostnadsfriGeneration {
  const parsed = generationSchema.safeParse(value);
  return parsed.success ? parsed.data : { ...UNKNOWN_KOSTNADSFRI_GENERATION };
}

function succeededGeneration(projectId: string, completedAtInput: Date | string | null): KostnadsfriGeneration {
  if (!completedAtInput) return { ...UNKNOWN_KOSTNADSFRI_GENERATION };
  const completedAt = new Date(completedAtInput);
  if (Number.isNaN(completedAt.getTime())) return { ...UNKNOWN_KOSTNADSFRI_GENERATION };
  return {
    state: "succeeded",
    completedAt: completedAt.toISOString(),
    siteId: /^[A-Za-z0-9_-]{1,120}$/.test(projectId) ? projectId : null,
  };
}

/**
 * How long an imported-base chat stays `in-progress` after its latest customer
 * turn or generation log without an AI version (SM-187). The build routes cap a
 * turn at 950 s (`maxDuration`); a turn still without an AI version or a failed
 * log after this window ended without a build (a question to the customer, the
 * customer's Avbryt or a cut function), and the state falls back to the value
 * before the turn, `not-started`.
 */
export const KOSTNADSFRI_GENERATION_IN_PROGRESS_WINDOW_MS = 30 * 60 * 1000;

function isFreshActivity(at: Date | string | null | undefined, now: Date): boolean {
  if (!at) return false;
  const time = new Date(at).getTime();
  return !Number.isNaN(time) && now.getTime() - time <= KOSTNADSFRI_GENERATION_IN_PROGRESS_WINDOW_MS;
}

export function resolveKostnadsfriGenerationProjection(input: {
  projectId: string;
  initialChatId: string | null;
  initialVersionId: string | null;
  completedAt: Date | string | null;
  latestGenerationSucceeded: boolean | null;
  /**
   * Kriterium B3 (2026-12-12): the bound initial version is imported HTML (the
   * draft, `kostnadsfri_draft`, or `imported_repo`), not an AI build. It never
   * counts as a succeeded generation; the first AI version in the chat does.
   */
  initialVersionImported?: boolean;
  /** When the initial version is imported: the first AI-generated version in the bound chat, else null. */
  firstAiVersionAt?: Date | string | null;
  /** When the initial version is imported: a customer turn reached the bound chat (an AI build was asked for). */
  generationRequested?: boolean;
  /**
   * When the initial version is imported, or the bound chat has no version yet
   * (the classic path, SM-216): the latest customer turn or generation log in
   * the bound chat. `in-progress` needs it within
   * {@link KOSTNADSFRI_GENERATION_IN_PROGRESS_WINDOW_MS} of `now`.
   */
  lastActivityAt?: Date | string | null;
  now?: Date;
}): KostnadsfriGeneration {
  if (input.initialVersionId && input.initialVersionImported) {
    if (input.firstAiVersionAt) return succeededGeneration(input.projectId, input.firstAiVersionAt);
    if (input.latestGenerationSucceeded === false) return { state: "failed", completedAt: null, siteId: null };
    const requested = input.generationRequested || input.latestGenerationSucceeded === true;
    return requested && isFreshActivity(input.lastActivityAt, input.now ?? new Date())
      ? { state: "in-progress", completedAt: null, siteId: null }
      : { state: "not-started", completedAt: null, siteId: null };
  }
  if (input.initialVersionId) return succeededGeneration(input.projectId, input.completedAt);
  if (!input.initialChatId) {
    return { state: "not-started", completedAt: null, siteId: null };
  }
  if (input.latestGenerationSucceeded === false) return { state: "failed", completedAt: null, siteId: null };
  // SM-216: the chat is bound before its first version; without a fresh turn
  // or log the turn ended without a build, as on the imported path.
  return isFreshActivity(input.lastActivityAt, input.now ?? new Date())
    ? { state: "in-progress", completedAt: null, siteId: null }
    : { state: "not-started", completedAt: null, siteId: null };
}

const quickCount = z.number().int().nonnegative();
const quickBuilderStatsSchema = z.object({
  activated: z.boolean(),
  completedEdits: quickCount.max(3),
  mailMessageId: z.string().regex(/^[a-f0-9]{32}$/).nullable(),
}).refine((stats) => stats.activated || (stats.completedEdits === 0 && stats.mailMessageId === null));

export type KostnadsfriQuickBuilderStats = z.infer<typeof quickBuilderStatsSchema>;

const isoDateTime = z.string().datetime({ offset: true });

const stepEventSchema = z.enum(KOSTNADSFRI_STEP_EVENTS);

/**
 * Direct-link steps per invitation (additive, 2026-12-07). `byMail` has one
 * entry per verified mail id (an accepted mail event for the same slug) with
 * the first time each step was reached; `unlinked` counts step rows without a
 * verified mail id and omits zero keys.
 */
const registerStepsSchema = z.object({
  byMail: z.array(z.object({
    messageId: z.string().regex(/^[a-f0-9]{32}$/),
    variant: z.enum(["text", "animated"]),
    mailStep: z.enum(["first", "follow"]),
    firstAt: z.partialRecord(stepEventSchema, isoDateTime),
  })),
  unlinked: z.partialRecord(stepEventSchema, z.number().int().positive()),
});

export type KostnadsfriRegisterSteps = z.infer<typeof registerStepsSchema>;

const registerPageSchema = z.object({
  slug: z.string(),
  companyName: z.string(),
  contactEmail: z.string().nullable(),
  contactName: z.string().nullable(),
  status: z.string().nullable(),
  sentAt: z.string().datetime({ offset: true }).nullable(),
  source: z.string().nullable(),
  createdAt: z.string().datetime({ offset: true }).nullable(),
  expiresAt: z.string().datetime({ offset: true }).nullable(),
  unsubscribedAt: z.string().datetime({ offset: true }).nullable(),
  visits: z.number().int().nonnegative().nullable(),
  verified: z.number().int().nonnegative().nullable(),
  started: z.number().int().nonnegative().nullable(),
  quick: z.object({
    views: quickCount,
    accounts: quickCount,
    downloads: quickCount,
    requests: quickCount,
    edits: quickCount,
    errors: quickCount,
  }).nullable().optional(),
  quickBuilder: quickBuilderStatsSchema.nullable().optional(),
  generation: z.unknown().optional(),
  steps: registerStepsSchema.nullable().optional(),
  accountSaved: z.boolean().nullable().optional(),
});

/**
 * Pagination envelope. A consumer must be able to tell a capped partial read
 * from a complete export: `complete=false` always carries a `nextCursor`,
 * `complete=true` never does.
 */
const registryEnvelopeSchema = z
  .object({
    checkedAt: isoDateTime,
    returned: z.number().int().nonnegative(),
    limit: z.number().int().positive(),
    complete: z.boolean(),
    nextCursor: z.string().regex(/^\d+$/).nullable(),
    paginationMode: z.enum(["legacy-send-order", "complete-id-order"]).optional(),
  })
  .refine((value) => value.complete === (value.nextCursor === null), {
    message: "complete=false requires nextCursor; complete=true forbids it",
  });

/** Analytics availability. Unavailable analytics can never claim completeness. */
const analyticsEnvelopeSchema = z
  .object({
    available: z.boolean(),
    windowDays: z.number().int().positive(),
    checkedAt: isoDateTime,
    complete: z.boolean(),
  })
  .refine((value) => value.available || !value.complete, {
    message: "unavailable analytics cannot be complete",
  });

const generationEnvelopeSchema = z.object({
  available: z.boolean(),
  checkedAt: isoDateTime,
});

/** Step read availability (additive). Unavailable steps can never claim completeness. */
const stepsEnvelopeSchema = z
  .object({
    available: z.boolean(),
    windowDays: z.number().int().positive(),
    checkedAt: isoDateTime,
    complete: z.boolean(),
  })
  .refine((value) => value.available || !value.complete, {
    message: "unavailable steps cannot be complete",
  });

/**
 * How an address came onto the suppression list: the mail's one-click button,
 * a «nej tack» found in the inbox, an address added by hand through the API,
 * or a company row that was already unsubscribed when the list was created.
 */
export const KOSTNADSFRI_SUPPRESSION_SOURCES = ["one-click", "reply", "manual", "page"] as const;
export type KostnadsfriSuppressionSource = (typeof KOSTNADSFRI_SUPPRESSION_SOURCES)[number];

export type KostnadsfriSuppression = {
  /** Normalized address (trimmed, lower case). */
  email: string;
  suppressedAt: string;
  source: string;
};

/**
 * Suppression list per mail address (additive, 2026-12-14). The list is not
 * paged with the company rows: every register response carries it whole, up to
 * a cap. `available=false` means the list could not be read, never that it is
 * empty; `complete=false` means the cap cut it and an address may be missing.
 */
const suppressionsEnvelopeSchema = z
  .object({
    available: z.boolean(),
    checkedAt: isoDateTime,
    complete: z.boolean(),
    addresses: z.array(z.object({
      email: z.string().min(1).max(320),
      suppressedAt: isoDateTime,
      source: z.string().min(1),
    })),
  })
  .refine((value) => value.available || (!value.complete && value.addresses.length === 0), {
    message: "an unavailable suppression list cannot be complete or carry addresses",
  });

export type KostnadsfriSuppressionsEnvelope = z.infer<typeof suppressionsEnvelopeSchema>;

const registerResponseSchema = z
  .object({
    success: z.literal(true),
    pages: z.array(registerPageSchema),
    registry: registryEnvelopeSchema,
    analytics: analyticsEnvelopeSchema,
    generation: generationEnvelopeSchema,
    steps: stepsEnvelopeSchema.optional(),
    suppressions: suppressionsEnvelopeSchema.optional(),
  })
  .superRefine((response, ctx) => {
    response.pages.forEach((page, index) => {
      if (response.steps && !response.steps.available && page.steps != null) {
        ctx.addIssue({
          code: "custom",
          path: ["pages", index, "steps"],
          message: "unavailable steps require null page steps",
        });
      }
      if (!response.analytics.available) {
        if (page.quick != null) {
          ctx.addIssue({
            code: "custom",
            path: ["pages", index, "quick"],
            message: "unavailable analytics requires null quick metrics",
          });
        }
        for (const field of ["visits", "verified", "started"] as const) {
          if (page[field] !== null) {
            ctx.addIssue({
              code: "custom",
              path: ["pages", index, field],
              message: "unavailable analytics requires null page metrics",
            });
          }
        }
      }
      if (
        !response.generation.available &&
        normalizeKostnadsfriGeneration(page.generation).state !== "unknown"
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["pages", index, "generation"],
          message: "unavailable generation requires an unknown page projection",
        });
      }
    });
  });

export type KostnadsfriRegisterEnvelopes = Pick<
  z.infer<typeof registerResponseSchema>,
  "registry" | "analytics" | "generation" | "steps" | "suppressions"
>;

/** Validates the whole advertised GET contract, including its metadata envelopes. */
export function parseKostnadsfriRegisterEnvelopes(value: unknown): KostnadsfriRegisterEnvelopes {
  const { registry, analytics, generation, steps, suppressions } = registerResponseSchema.parse(value);
  return {
    registry,
    analytics,
    generation,
    ...(steps !== undefined && { steps }),
    ...(suppressions !== undefined && { suppressions }),
  };
}

export type ParsedKostnadsfriRegisterPage = Omit<
  z.infer<typeof registerPageSchema>,
  "generation"
> & {
  generation: KostnadsfriGeneration;
  mailType: KostnadsfriMailType;
};

export function parseKostnadsfriRegisterResponse(value: unknown): ParsedKostnadsfriRegisterPage[] {
  const response = registerResponseSchema.parse(value);
  return response.pages.map((page) => ({
    ...page,
    generation: normalizeKostnadsfriGeneration(page.generation),
    mailType: mailTypeFromSource(page.source),
  }));
}
