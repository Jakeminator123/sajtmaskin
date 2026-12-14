import { z } from "zod";
import { acceptedRegistryChoiceSchema, registryCustomerRequestSchema, registryImageRedactionsSchema } from "@/lib/openclaw/registry-choice";
import { verifiedRegistryChoicesSchema } from "@/lib/openclaw/registry-advice-receipt";
import { acceptedRegistryReferenceSchema } from "@/lib/openclaw/component-proposal";
import { MAX_CHAT_MESSAGE_CHARS, MAX_CHAT_SYSTEM_CHARS } from "@/lib/builder/prompt-limits";
import { QUICK_START_ID_PATTERN } from "@/lib/kostnadsfri/quick-start";
import {
  ACCEPTED_MODEL_IDS,
  DEFAULT_MODEL_ID,
  type CanonicalModelId,
} from "@/lib/models/catalog";

export type ModelTier = CanonicalModelId;

const MAX_ATTACHMENTS_PER_MESSAGE = 24;
const MAX_ATTACHMENT_URL_CHARS = 16_384;
const MAX_ATTACHMENT_FILENAME_CHARS = 512;
const MAX_ATTACHMENT_LABEL_CHARS = 200;
const MAX_CHAT_ID_CHARS = 128;

const attachmentSchema = z.object({
  type: z.string().max(64).optional(),
  url: z.string().max(MAX_ATTACHMENT_URL_CHARS).url("Attachment must have a valid URL"),
  filename: z.string().max(MAX_ATTACHMENT_FILENAME_CHARS).optional(),
  mimeType: z.string().max(128).optional(),
  size: z.number().nonnegative().optional(),
  purpose: z.string().max(MAX_ATTACHMENT_LABEL_CHARS).optional(),
});

const modelIdSchema = z.enum(
  ACCEPTED_MODEL_IDS as unknown as [string, ...string[]],
);

const MAX_PROMPT_META_TEXT_CHARS = MAX_CHAT_MESSAGE_CHARS;
const MAX_PROMPT_META_LABEL_CHARS = 200;

const promptMetaSchema = z
  .object({
    // The composer has already routed this send to code generation. Read-only
    // questions use Sajtagent's chat endpoint.
    engineOperation: z.literal("build").optional(),
    heroCorrectionSource: z.strictObject({
      versionId: z.string().min(1).max(128),
      filesRevision: z.string().regex(/^[0-9a-f]{32}$/),
    }).optional(),
    heroCorrectionFilesRevision: z.string().regex(/^[0-9a-f]{32}$/).optional(),
    postBuildRepairFilesRevision: z.string().regex(/^[0-9a-f]{32}$/).optional(),
    postBuildRepairExecution: z.strictObject({
      agentCustomerTurnId: z.string().trim().min(1).max(200),
      agentActionId: z.string().trim().min(1).max(200),
      baseActionId: z.string().trim().min(1).max(200),
      attemptId: z.string().trim().min(1).max(200),
      trigger: z.enum(["automatic", "explicit"]),
    }).optional(),
    buildOrder: z.object({
      registryChoice: acceptedRegistryChoiceSchema.optional(),
      registryAdviceReceipt: verifiedRegistryChoicesSchema.optional(),
      registryCustomerRequest: registryCustomerRequestSchema.optional(),
      registryImageRedactions: registryImageRedactionsSchema.optional(),
      registryReference: acceptedRegistryReferenceSchema.optional(),
    }).passthrough().optional(),
    promptOriginal: z.string().max(MAX_PROMPT_META_TEXT_CHARS).optional(),
    promptFormatted: z.string().max(MAX_PROMPT_META_TEXT_CHARS).optional(),
    promptAssistModel: z.string().max(MAX_PROMPT_META_LABEL_CHARS).optional(),
    promptAssistDeep: z.boolean().optional(),
    buildIntent: z.string().max(MAX_PROMPT_META_LABEL_CHARS).optional(),
    buildMethod: z.string().max(MAX_PROMPT_META_LABEL_CHARS).optional(),
    formattedChanged: z.boolean().optional(),
    promptLength: z.number().int().nonnegative().optional(),
    formattedLength: z.number().int().nonnegative().optional(),
    attachmentsCount: z.number().int().nonnegative().optional(),
    planMode: z.boolean().optional(),
    /** Own-engine: edit base = this version's `files_json` (canonical store). */
    engineBaseVersionId: z.string().min(1).max(128).optional(),
    promptSourceKind: z.string().max(MAX_PROMPT_META_LABEL_CHARS).optional(),
    promptSourceTechnical: z.boolean().optional(),
    promptSourcePreservePayload: z.boolean().optional(),
    /**
     * Ägarbeslut 2026-12-12: the customer clicked to pay for a repair past
     * the two free ones on a version waived after our fault. Only an autofix
     * reads it; without it such a repair is refused before any work.
     */
    acceptPaidRepair: z.boolean().optional(),
    /**
     * `SM-201`, `SM-215`: the builder's automatic CSS autofix asks the server
     * to verify it as system-started (`system-autofix.ts`). The label grants
     * nothing by itself; only the server's own check does.
     */
    systemAutofix: z.literal(true).optional(),
    /**
     * B9: the turn's text is Alina's, sent unedited (her fill of the composer,
     * or her order through the builder bridge), also when pictures, an inspect
     * point or a Figma link ride along. Only the register-address guard reads it.
     */
    agentAuthored: z.literal(true).optional(),
    /** Byggval (init controls): structured page-count hint for the route plan. */
    pageCountHint: z.number().int().min(1).max(20).optional(),
    /** Byggval (init controls): structured style keywords for variant matching. */
    styleKeywordsHint: z.array(z.string().trim().min(1).max(40)).max(8).optional(),
    /** Byggval (init controls): structured complexity choice for BuildSpec. */
    complexityHint: z.enum(["simple", "medium", "complex"]).optional(),
    /** Alina's one-time start this turn carries: the build route admits one turn per start (`admitQuickStartTurn`). */
    quickStartId: z.string().regex(QUICK_START_ID_PATTERN).optional(),
    /**
     * L2 PR C: build the project's latest confirmed revision of the build
     * basis. Only the revision comes from the request; the server builds the
     * frozen basis (`claimPreparationStart`, `preparedCreateRequest`).
     */
    preparation: z.strictObject({ revision: z.number().int().min(1) }).optional(),
  })
  .partial()
  .passthrough()
  .refine((meta) => !(meta.engineOperation === "build" && meta.planMode), {
    path: ["engineOperation"],
    message: "A build command cannot also request plan mode.",
  });

export const createChatSchema = z.object({
  message: z
    .string()
    .trim()
    .min(1, "Message is required")
    .max(MAX_CHAT_MESSAGE_CHARS, `Message too long (max ${MAX_CHAT_MESSAGE_CHARS} chars)`),
  attachments: z.array(attachmentSchema).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
  system: z.string().max(MAX_CHAT_SYSTEM_CHARS).optional(),
  projectId: z.string().max(MAX_CHAT_ID_CHARS).optional(),
  modelId: modelIdSchema.optional().default(DEFAULT_MODEL_ID),
  thinking: z.boolean().optional(),
  imageGenerations: z.boolean().optional(),
  materializeImages: z.boolean().default(false),
  chatPrivacy: z.enum(["public", "private", "team-edit", "team", "unlisted"]).optional(),
  designSystemId: z.string().max(MAX_CHAT_ID_CHARS).optional(),
  meta: promptMetaSchema.optional(),
});

export const sendMessageSchema = z.object({
  message: z
    .string()
    .trim()
    .min(1, "Message is required")
    .max(MAX_CHAT_MESSAGE_CHARS, `Message too long (max ${MAX_CHAT_MESSAGE_CHARS} chars)`),
  attachments: z.array(attachmentSchema).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
  system: z.string().max(MAX_CHAT_SYSTEM_CHARS).optional(),
  modelId: modelIdSchema.optional(),
  thinking: z.boolean().optional(),
  imageGenerations: z.boolean().optional(),
  materializeImages: z.boolean().default(false),
  designSystemId: z.string().max(MAX_CHAT_ID_CHARS).optional(),
  /**
   * OpenClaw prepared-prompt fast lane: `"openclaw-prepared"` marks a
   * follow-up whose message is EXACTLY what OpenClaw filled into the builder
   * composer (client-tagged only when OC_EDIT is on). Loose string on purpose
   * — an unknown value must fail open to the normal path, never 400.
   */
  promptSource: z.string().max(40).optional(),
  meta: promptMetaSchema.optional(),
});
