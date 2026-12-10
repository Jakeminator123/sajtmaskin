import { z } from "zod";

const shortText = z.string().trim().min(1).max(240);
const DESIGN_ROUTE = /^\/(?:[\p{L}\p{N}._\[\]-]+\/)*[\p{L}\p{N}._\[\]-]*$/u;
// Structured Outputs cannot compile the Unicode escapes without JS's u flag.
// Validate the full route locally without exporting that pattern to the provider.
export const designRouteSchema = z.string().trim().max(120)
  .describe('Site route beginning with "/", using only path segments')
  .refine((route) => DESIGN_ROUTE.test(route), "Invalid site route");
const directionSchema = z.enum(["image-led", "type-led", "content-led"]);

const sectionNeedOutputSchema = z.object({
  section: shortText,
  visitorTask: shortText,
  query: shortText,
  route: designRouteSchema.nullable(),
  material: z.enum(["photo", "type", "data", "audio", "video", "diagram", "other"]).nullable(),
  media: z.enum(["none", "portrait", "landscape", "square"]).nullable(),
  textSpace: z.enum(["short", "long"]).nullable(),
  density: z.enum(["airy", "compact"]).nullable(),
  mobile: z.enum(["single-column", "stack", "horizontal-scroll"]).nullable(),
  interaction: shortText.nullable(),
  contactForm: z.enum(["required", "forbidden"]).nullable(),
});

const sectionNeedSchema = sectionNeedOutputSchema.partial({
  route: true, material: true, media: true, textSpace: true, density: true, mobile: true, interaction: true, contactForm: true,
});

const compositionOutputSchema = z.object({
  direction: directionSchema,
  opening: shortText,
  primaryAction: shortText,
  visualRole: shortText,
  mobile: shortText,
  sectionOrder: z.array(shortText).min(1).max(14),
  rhythm: shortText,
  signature: shortText.nullable(),
  motif: shortText.nullable(),
  typographicContrast: shortText.nullable(),
  paletteRoles: shortText.nullable(),
  sectionNeeds: z.array(sectionNeedOutputSchema).max(4),
});

// Versions and externally prepared briefs can predate the material plan.
export const compositionSchema = compositionOutputSchema
  .extend({ sectionNeeds: z.array(sectionNeedSchema).max(4) })
  .partial({ motif: true, typographicContrast: true, paletteRoles: true, sectionNeeds: true });

export const compositionOptionsOutputSchema = z.array(compositionOutputSchema).max(3);
export const compositionOptionsSchema = z.array(compositionSchema).max(3);

export const customerDesignDecisionsSchema = z.array(z.object({
  action: z.enum(["change", "preserve", "remove"]),
  aspect: z.enum(["palette", "typography", "imagery", "composition", "section"]),
  route: designRouteSchema.nullable(),
  section: shortText.nullable(),
  description: shortText,
  evidence: z.string().trim().min(1).max(500),
  direction: directionSchema.nullable(),
})).max(12);

export type DesignComposition = z.infer<typeof compositionSchema>;
export type CustomerDesignDecision = z.infer<typeof customerDesignDecisionsSchema>[number];

const designImageUrl = z.string().max(2048).regex(/^https:\/\/[^\s<>"`\\]+$/u);
const cropSchema = z.object({
  width: z.number().int().min(1).max(4096),
  height: z.number().int().min(1).max(4096),
  position: z.literal("center"),
});
/**
 * The brief's short English stock-photo search for the opening
 * (`imagery.openingPhotoQuery`). Plain words only, with the accents of English
 * loanwords (café) but not å, ä or ö: anything else, such as a Swedish
 * sentence or a long instruction, is not a usable search and leaves the
 * opening on its requested subject alone.
 */
const QUERY_WORD = "[a-zàâçéèêëîïñôûü]+";
const OPENING_PHOTO_QUERY = new RegExp(`^${QUERY_WORD}(?:[ '-]${QUERY_WORD})*(?:,? without ${QUERY_WORD}(?:[ '-]${QUERY_WORD})*)?$`);
const OPENING_PHOTO_QUERY_MAX_WORDS = 10;

export function readOpeningPhotoQuery(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const query = value.trim().replace(/ +/g, " ").toLowerCase();
  if (query.length < 3 || query.length > 80 || !OPENING_PHOTO_QUERY.test(query)) return null;
  return query.split(" ").length <= OPENING_PHOTO_QUERY_MAX_WORDS ? query : null;
}

const openingImageSchema = z.object({
  route: z.literal("/"),
  section: z.literal("hero"),
  requestedSubject: shortText.nullable(),
  /** Only a value `readOpeningPhotoQuery` accepted; absent on plans that predate it. */
  searchQuery: z.string().trim().min(3).max(80).optional(),
  selected: z.object({
    /** `ai-generated`: etapp B1, en AI-bild när fotosökningen missade. */
    source: z.enum(["customer-choice", "customer-upload", "unsplash", "open-photo", "ai-generated"]),
    url: designImageUrl,
    desktop: cropSchema,
    mobile: cropSchema,
  }).nullable(),
  fallback: z.literal("graphic"),
});

export type OpeningImagePlan = z.infer<typeof openingImageSchema>;

const designPlanSchema = z.object({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  origin: z.enum(["customer", "version", "model"]),
  composition: compositionSchema.nullable(),
  sectionDecisions: customerDesignDecisionsSchema,
  excludedCapabilities: z.array(z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)).max(64),
  site: shortText.nullable(),
  primaryAction: shortText.nullable(),
  routes: z.array(designRouteSchema).max(10),
  assets: z.array(z.object({
    kind: z.enum(["image", "figma", "brief"]),
    label: shortText,
    url: designImageUrl.optional(),
    purpose: shortText.optional(),
  })).max(12),
  imagery: z.object({ opening: openingImageSchema }).optional(),
});

export type DesignPlan = z.infer<typeof designPlanSchema>;
const PART_TYPE = "version-design-plan";

export function buildVersionDesignPlanPart(versionId: string, plan: DesignPlan) {
  return { type: PART_TYPE, versionId, plan };
}

/** Call with the persisted assistant message linked to this version. */
export function readVersionDesignPlan(uiParts: unknown, versionId: string): DesignPlan | null {
  if (!Array.isArray(uiParts)) return null;
  const parts = uiParts.filter((part) => part?.type === PART_TYPE && part.versionId === versionId);
  if (parts.length !== 1) return null;
  const result = designPlanSchema.safeParse(parts[0].plan);
  return result.success ? result.data : null;
}

export const DESIGN_DECISION_GUIDANCE =
  "In designDecisions, report only design choices explicitly made by the customer. Use change, preserve or remove and the narrowest named page and section (null when absent). Include the exact supporting quote. Set direction only when the customer explicitly asks for an image-led, type-led or content-led composition. Never list model suggestions as customer design decisions, and leave this array empty for a fact-only or technical-only edit.";

export const COMPOSITION_OPTIONS_GUIDANCE = [
  "For a new website or app with an open layout, or a requested redesign, propose two or three distinct compositions in designCompositions with your recommendation first. Keep customer facts, choices, exclusions and the main visitor action intact. Use different directions (image-led, type-led, content-led) suited to the content. For a dashboard, give the visitor's work surface and common task priority over a marketing opening.",
  "Describe the first viewport, focal motif, visual role, mobile reading order, section order and rhythm. Explain the typographic contrast between headings and body, and how the brief's background, text and accent colors serve the composition. Set signature to null unless a distinctive detail serves the subject or task. Use null for unused nullable fields.",
  "For up to four important sections use sectionNeeds. Name the section, route if relevant, what the visitor should be able to do (visitorTask), and natural-language layout and component search terms (query). Set contactForm to required or forbidden only for an explicit customer instruction about a form in this section, otherwise null. Choose a material role and media shape only where useful. Account for text length, density and mobile reading or interaction. Use null for unused scalar fields and [] when no section needs extra guidance.",
  "Use supplied or approved media, or state the need and plan a viable treatment without that asset. For example, visitors could browse project drawings in a compact index, compare supplied audio mixes, or find today's dishes in a typographic menu. A local React component with CSS, SVG, Canvas or Web Audio can serve a specific task using available content. Keep controls keyboard and touch accessible. If motion clarifies the task, say what moves, what triggers it and what it communicates, with a reduced-motion equivalent.",
  "Never invent assets, figures, customer claims, services or sections. Treat local presentation as layout or interaction, without requesting extra capabilities, providers or packages. Return [] for a small follow-up or when the customer already fixed the composition.",
].join("\n");
