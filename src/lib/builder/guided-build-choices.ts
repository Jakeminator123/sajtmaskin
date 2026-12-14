import { z } from "zod/v4";
import {
  initDossierIdsSchema,
  normalizeInitDossierExclusions,
  initHeroChoiceSchema,
  initRegistryIdSchema,
  initTemplateIdSchema,
  MAX_PAGE_COUNT_CHOICE,
  SITE_TYPE_SCAFFOLD_IDS,
  type InitBuildChoices,
  type SiteTypeChoice,
} from "./init-build-choices";

export const GUIDED_BUILD_SOURCE = "guided-init";

export type GuidedBuildInput = {
  prompt: string;
  choices: InitBuildChoices;
  dossierIds?: string[];
  variantId?: string;
};

/** Persist the same choices that the regular builder can edit before generation. */
export const guidedBuildChoicesSchema = z.strictObject({
  buildTarget: z.enum(["auto", "website", "app"]),
  siteType: z.custom<SiteTypeChoice>(
    (value) => value === "auto" || (typeof value === "string" && Object.hasOwn(SITE_TYPE_SCAFFOLD_IDS, value)),
  ),
  pageCount: z.number().int().min(0).max(MAX_PAGE_COUNT_CHOICE),
  complexity: z.enum(["auto", "simple", "medium", "complex"]),
  style: z.enum(["auto", "warm", "corporate", "bold", "editorial", "minimal"]),
  colorMode: z.enum(["auto", "light", "dark"]),
  tone: z.enum(["auto", "professional", "warm", "playful"]),
  hero: initHeroChoiceSchema.optional(),
  variantId: initRegistryIdSchema.optional(),
  inspirationTemplateId: initTemplateIdSchema.optional(),
  dossierIds: initDossierIdsSchema.optional(),
  excludedDossierIds: initDossierIdsSchema.optional(),
  primaryDossierId: initRegistryIdSchema.optional(),
}).refine(
  (choices) => !choices.primaryDossierId || choices.dossierIds?.includes(choices.primaryDossierId),
  { path: ["primaryDossierId"], message: "Huvudfunktionen måste finnas bland de valda funktionerna." },
).transform(normalizeInitDossierExclusions) satisfies z.ZodType<InitBuildChoices>;

export function prepareGuidedChoices({ choices, dossierIds, variantId }: GuidedBuildInput) {
  return guidedBuildChoicesSchema.parse({
    ...choices,
    ...(dossierIds ? { dossierIds } : {}),
    ...(variantId ? { variantId } : {}),
  });
}

export function readGuidedChoices(source: unknown, payload: unknown): InitBuildChoices | null {
  if (source !== GUIDED_BUILD_SOURCE || !payload || typeof payload !== "object" || !("guidedChoices" in payload)) {
    return null;
  }
  const result = guidedBuildChoicesSchema.safeParse(payload.guidedChoices);
  return result.success ? result.data : null;
}
