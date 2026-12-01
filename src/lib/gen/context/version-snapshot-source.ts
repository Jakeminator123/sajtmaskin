const TYPE = "version-snapshot-source";

export type VersionSnapshotSource = { versionId: string; filesRevision: string };

export function isVersionSnapshotRevision(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
}

export function buildVersionSnapshotSourcePart(versionId: string, source: VersionSnapshotSource) {
  return { type: TYPE, versionId, sourceVersionId: source.versionId, sourceFilesRevision: source.filesRevision };
}

export function readVersionSnapshotSource(uiParts: unknown, versionId: string): VersionSnapshotSource | undefined {
  if (!Array.isArray(uiParts)) return;
  const parts = uiParts.filter((part) => part?.type === TYPE && part.versionId === versionId);
  if (parts.length !== 1) return;
  const { sourceVersionId, sourceFilesRevision } = parts[0];
  if (typeof sourceVersionId === "string" && sourceVersionId.length > 0 && isVersionSnapshotRevision(sourceFilesRevision)) {
    return { versionId: sourceVersionId, filesRevision: sourceFilesRevision };
  }
}
