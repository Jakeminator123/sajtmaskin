import { z } from "zod";

const shortText = z.string().trim().min(1).max(240);
export const designRouteSchema = z.string().trim().max(120).regex(/^\/(?:[\p{L}\p{N}._\[\]-]+\/)*[\p{L}\p{N}._\[\]-]*$/u);
const directionSchema = z.enum(["image-led", "type-led", "content-led"]);

export const compositionSchema = z.object({
  direction: directionSchema,
  opening: shortText,
  primaryAction: shortText,
  visualRole: shortText,
  mobile: shortText,
  sectionOrder: z.array(shortText).min(1).max(14),
  rhythm: shortText,
  signature: shortText,
});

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

const designPlanSchema = z.object({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  origin: z.enum(["customer", "version", "model"]),
  composition: compositionSchema.nullable(),
  sectionDecisions: customerDesignDecisionsSchema,
  excludedCapabilities: z.array(z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)).max(64),
  site: shortText.nullable(),
  primaryAction: shortText.nullable(),
  routes: z.array(designRouteSchema).max(10),
  assets: z.array(z.object({ kind: z.enum(["image", "figma", "brief"]), label: shortText })).max(12),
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

export const COMPOSITION_OPTIONS_GUIDANCE =
  "For a new creative website, propose two or three distinct directions in designCompositions, keeping the same customer facts, constraints and main action across all options. Use different directions (image-led, type-led, content-led); specify what is seen first, the main action, visual role, mobile arrangement, section order, rhythm and one signature detail. Put your recommendation first. Never propose a section the customer excluded or an unsupported asset or business fact. For a small follow-up or clearly fixed composition return an empty array.";
