import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  verifiedRegistryChoicesSchema,
  type VerifiedRegistryChoices,
} from "./registry-advice-receipt";

type AdviceIdentity = { chatId: string; assistantMessageId: string };

function contentDigest(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

function signature(
  { chatId, assistantMessageId }: AdviceIdentity,
  { itemIds, versionId, filesRevision, bodyDigest }: Omit<VerifiedRegistryChoices, "signature">,
  key: string,
): string {
  return createHmac("sha256", key)
    .update(JSON.stringify(["registry-advice-v1", chatId, assistantMessageId, versionId, filesRevision, itemIds, bodyDigest]))
    .digest("hex");
}

export function signRegistryAdviceReceipt(
  identity: AdviceIdentity,
  content: string,
  selection: Pick<VerifiedRegistryChoices, "versionId" | "filesRevision" | "itemIds">,
  key: string,
): VerifiedRegistryChoices {
  const receipt = { ...selection, bodyDigest: contentDigest(content) };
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
  if (identity.content !== undefined && contentDigest(identity.content) !== verified.bodyDigest) return false;
  return timingSafeEqual(
    Buffer.from(verified.signature, "hex"),
    Buffer.from(signature(identity, verified, key), "hex"),
  );
}
