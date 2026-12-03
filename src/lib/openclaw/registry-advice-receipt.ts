import { z } from "zod";
import { registrySourceRevisionSchema } from "./registry-choice";
import { componentIdSchema } from "./registry-item-id";

export const REGISTRY_ADVICE_HEADER = "X-Sajtmaskin-Registry-Advice";
export const REGISTRY_ADVICE_MAX_ITEMS = 6;
export const registryItemIdSchema = componentIdSchema;
export const registryAdviceMessageIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,120}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);

export const verifiedRegistryChoicesSchema = z.object({
  itemIds: z.array(registryItemIdSchema).min(1).max(REGISTRY_ADVICE_MAX_ITEMS),
  versionId: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/),
  filesRevision: z.string().regex(/^[a-f0-9]{32}$/).nullable(),
  bodyDigest: digest,
  installation: z.strictObject({
    sourceRevisions: z.record(registryItemIdSchema, registrySourceRevisionSchema),
    customerRequestDigest: digest,
  }).optional(),
  signature: digest,
}).strict();

export type VerifiedRegistryChoices = z.infer<typeof verifiedRegistryChoicesSchema>;

export function readRegistryAdviceHeader(headers: Headers): VerifiedRegistryChoices | undefined {
  const raw = headers.get(REGISTRY_ADVICE_HEADER);
  if (!raw) return undefined;
  try {
    const parsed = verifiedRegistryChoicesSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
