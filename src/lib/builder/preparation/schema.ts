/**
 * Strict schemas for the build basis and the three preparation routes. The
 * client never sends an account, a project, a row id or a server-owned field
 * (`sources`, `brief`): every object is strict, so such a key is a schema
 * error (422), never ignored.
 */
import { z } from "zod/v4";
import { guidedBuildChoicesSchema } from "@/lib/builder/guided-build-choices";
import { addressSchema, postalCodeSchema } from "@/lib/projects/business-facts-schema";
import { sketchBasisSchema } from "./sketch-basis";
import { MAX_SOURCE_PHOTOS } from "./types";
import { hostedMediaUrl } from "@/lib/openclaw/source-page";
import { parseMediaLibraryId } from "@/lib/media/media-library-id";
import type {
  CapacityReport,
  ConfirmedPreparationPayload,
  FrozenSourcesV1,
  PreparationBasisV1,
  PreparationDraftPayload,
} from "./types";

/** Same ceiling as the guest's client draft (`MAX_TEXT_CHARS` in `pending-builder-draft.ts`). */
export const PREPARATION_PROMPT_MAX_CHARS = 20_000;

// Input hygiene for the free-text lists, not capacity: the build never sees more than this.
const REQUIREMENT_TEXT_MAX_CHARS = 500;
const REQUIREMENT_LIST_MAX_ITEMS = 30;
const SUGGESTION_TEXT_MAX_CHARS = 2_000;
const SUGGESTION_MAX_ITEMS = 30;
const THEME_VALUE_MAX_CHARS = 64;

const requirementText = z.string().trim().min(1).max(REQUIREMENT_TEXT_MAX_CHARS);
const requirementList = z.array(requirementText).max(REQUIREMENT_LIST_MAX_ITEMS);
const themeValue = z.string().trim().min(1).max(THEME_VALUE_MAX_CHARS);

export const preparationDigestSchema = z.string().regex(/^[0-9a-f]{64}$/);

export const preparationBasisSchema = z.strictObject({
  version: z.literal(1),
  entry: z.enum(["builder", "guided-init", "mail-quickstart", "lab"]),
  prompt: z.string().max(PREPARATION_PROMPT_MAX_CHARS),
  choices: guidedBuildChoicesSchema,
  theme: z.strictObject({
    designThemePreset: themeValue.nullable(),
    themeColors: z.strictObject({ primary: themeValue, secondary: themeValue, accent: themeValue }).nullable(),
  }),
  requirements: z.strictObject({
    goals: requirementList,
    tone: requirementText.nullable(),
    include: requirementList,
    exclude: requirementList,
  }),
  suggestions: z
    .array(
      z.strictObject({
        id: z.string().trim().min(1).max(100),
        text: z.string().trim().min(1).max(SUGGESTION_TEXT_MAX_CHARS),
        by: z.literal("alina"),
      }),
    )
    .max(SUGGESTION_MAX_ITEMS),
  factSuggestions: z.strictObject({
    registerAddress: z
      .strictObject({
        street: addressSchema.shape.street,
        postalCode: postalCodeSchema,
        city: addressSchema.shape.city,
        source: z.literal("register"),
        status: z.literal("unconfirmed"),
      })
      .nullable(),
  }),
  sketch: sketchBasisSchema,
  sourcePhotos: z.array(z.strictObject({
    // Keep old numeric ids unchanged for the confirmation digest. New int8 ids are decimal strings.
    id: z.union([z.number(), z.string()]).refine((id) => parseMediaLibraryId(id) !== null),
    url: z.string().max(2048).refine((url) => hostedMediaUrl(url) === url),
    sourceKey: z.string().regex(/^[a-f0-9]{64}$/),
    hero: z.literal(true).optional(),
  })).max(MAX_SOURCE_PHOTOS).refine((photos) =>
    photos.filter((photo) => photo.hero).length <= 1 &&
    new Set(photos.map((p) => String(p.id))).size === photos.length &&
    new Set(photos.map((p) => p.sourceKey)).size === photos.length &&
    new Set(photos.map((p) => p.url)).size === photos.length).optional(),
}) satisfies z.ZodType<PreparationBasisV1>;

/** `PUT /api/projects/[id]/preparation`. A prefill may only create the first draft. */
export const preparationSaveBodySchema = z
  .strictObject({
    baseRevision: z.number().int().min(1).nullable(),
    saveId: z.uuid(),
    by: z.enum(["customer", "alina", "prefill"]),
    basis: preparationBasisSchema,
  })
  .refine((body) => body.by !== "prefill" || body.baseRevision === null, {
    path: ["baseRevision"],
    message: "Ett förifyllt utkast skapar bara ett första utkast.",
  });

/** `POST /api/projects/[id]/preparation/confirm`. */
export const preparationConfirmBodySchema = z.strictObject({
  revision: z.number().int().min(1),
  digest: preparationDigestSchema,
  acknowledgedCapacity: preparationDigestSchema.optional(),
});

const capacityReportSchema = z.strictObject({
  transport: z.enum(["init-choices", "agent-order"]),
  items: z.array(
    z.strictObject({
      key: z.enum(["pages", "softFunctions", "effects", "hardConnections", "components", "orderText", "sketch", "sources"]),
      limit: z.number().int().nullable(),
      requested: z.number().int(),
      outcome: z.enum(["fits", "deferred", "reduced", "rejected"]),
      ids: z.array(z.string()),
      customerText: z.string(),
    }),
  ),
  digest: preparationDigestSchema,
}) satisfies z.ZodType<CapacityReport>;

const factsSchema = z.strictObject({
  // Written by the server from `readBusinessFactsForProject`; read back as stored.
  business: z.custom<NonNullable<ConfirmedPreparationPayload["facts"]["business"]>>(
    (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value),
  ).nullable(),
  lastSetAt: z.string().nullable(),
});

/** The sketch's sources as the server froze them at confirmation (L4 PR E). Never sent by a client. */
export const frozenSourcesSchema = z.strictObject({
  v: z.literal(1),
  items: z.array(
    z.strictObject({
      item: z.string(),
      ref: z.strictObject({ registry: z.string(), name: z.string(), style: z.string().optional() }),
      provider: z.enum(["catalogue", "studio"]),
      type: z.string().nullable(),
      contentDigest: preparationDigestSchema,
      fileDigests: z.record(z.string(), preparationDigestSchema),
      npm: z.array(z.string()),
      registryDependencies: z.array(z.string()),
      license: z.string().nullable(),
      compatibility: z.enum(["candidate", "needs-adaptation", "incompatible", "unknown"]),
      complete: z.boolean(),
      warnings: z.array(z.string()),
      use: z.enum(["reference", "structure", "none"]),
      reason: z.string(),
      chars: z.number().int().min(0),
    }),
  ),
  digest: preparationDigestSchema,
  budgetChars: z.number().int().min(0),
}) satisfies z.ZodType<FrozenSourcesV1>;

/** A stored draft as the server wrote it. */
export const preparationDraftPayloadSchema = z.strictObject({
  v: z.literal(1),
  revision: z.number().int().min(1),
  digest: preparationDigestSchema,
  basis: preparationBasisSchema,
  lastSaveId: z.string(),
  updatedBy: z.enum(["customer", "alina", "prefill"]),
  updatedAt: z.string(),
  confirmed: z
    .strictObject({
      revision: z.number().int().min(1),
      digest: preparationDigestSchema,
      id: z.string(),
      startedBy: z.string().nullable(),
    })
    .nullable(),
}) satisfies z.ZodType<PreparationDraftPayload>;

/** A stored confirmation as the server wrote it. */
export const confirmedPreparationPayloadSchema = z.strictObject({
  v: z.literal(1),
  revision: z.number().int().min(1),
  digest: preparationDigestSchema,
  confirmationDigest: preparationDigestSchema,
  basis: preparationBasisSchema,
  facts: factsSchema,
  capacity: capacityReportSchema,
  // Optional: a confirmation without a sketch with sources, and every row written before L4 PR E, has none.
  sources: frozenSourcesSchema.optional(),
  confirmedAt: z.string(),
  confirmedBy: z.literal("customer"),
}) satisfies z.ZodType<ConfirmedPreparationPayload>;
