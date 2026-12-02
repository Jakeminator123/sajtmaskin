const TYPE = "version-order-origin";

type VersionOrderOrigin = { versionId: string; messageId: string };

export function buildVersionOrderOriginPart(versionId: string, origin: VersionOrderOrigin) {
  return { type: TYPE, versionId, sourceVersionId: origin.versionId, sourceMessageId: origin.messageId };
}

export function readVersionOrderOrigin(parts: unknown, versionId: string): VersionOrderOrigin | undefined {
  if (!Array.isArray(parts)) return;
  const matches = parts.filter(part => part?.type === TYPE && part.versionId === versionId);
  if (matches.length !== 1) return;
  const { sourceVersionId, sourceMessageId } = matches[0];
  if (typeof sourceVersionId === "string" && sourceVersionId && typeof sourceMessageId === "string" && sourceMessageId) {
    return { versionId: sourceVersionId, messageId: sourceMessageId };
  }
}
