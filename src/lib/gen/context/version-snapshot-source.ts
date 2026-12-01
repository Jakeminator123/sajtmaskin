const TYPE = "version-snapshot-source";

export function buildVersionSnapshotSourcePart(versionId: string, sourceVersionId: string) {
  return { type: TYPE, versionId, sourceVersionId };
}

export function readVersionSnapshotSource(uiParts: unknown, versionId: string): string | undefined {
  if (!Array.isArray(uiParts)) return;
  const parts = uiParts.filter((part) => part?.type === TYPE && part.versionId === versionId);
  if (parts.length !== 1) return;
  const source = parts[0].sourceVersionId;
  return typeof source === "string" && source.length > 0 ? source : undefined;
}
