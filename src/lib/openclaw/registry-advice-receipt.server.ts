import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  verifiedRegistryChoicesSchema,
  type VerifiedRegistryChoices,
} from "./registry-advice-receipt";

type AdviceIdentity = { chatId: string; assistantMessageId: string };

export function registryAdviceContentDigest(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

function signature(
  { chatId, assistantMessageId }: AdviceIdentity,
  { itemIds, versionId, filesRevision, bodyDigest, installation }: Omit<VerifiedRegistryChoices, "signature">,
  key: string,
): string {
  const binding = [chatId, assistantMessageId, versionId, filesRevision, itemIds, bodyDigest];
  const payload = installation
    ? ["registry-advice-v2", ...binding, installation.customerRequestDigest, Object.entries(installation.sourceRevisions).sort()]
    : ["registry-advice-v1", ...binding];
  return createHmac("sha256", key).update(JSON.stringify(payload)).digest("hex");
}

export function signRegistryAdviceReceipt(
  identity: AdviceIdentity,
  content: string,
  selection: Pick<VerifiedRegistryChoices, "versionId" | "filesRevision" | "itemIds" | "installation">,
  key: string,
): VerifiedRegistryChoices {
  const receipt = { ...selection, bodyDigest: registryAdviceContentDigest(content) };
  return { ...receipt, signature: signature(identity, receipt, key) };
}

export function verifyRegistryAdviceReceipt(
  receipt: unknown,
  identity: AdviceIdentity & { content?: string },
  key: string | undefined,
): receipt is VerifiedRegistryChoices {
  const parsed = verifiedRegistryChoicesSchema.safeParse(receipt);
  if (!key || !parsed.success) return false;
  const verified = parsed.data;
  if (identity.content !== undefined && registryAdviceContentDigest(identity.content) !== verified.bodyDigest) return false;
  return timingSafeEqual(
    Buffer.from(verified.signature, "hex"),
    Buffer.from(signature(identity, verified, key), "hex"),
  );
}
