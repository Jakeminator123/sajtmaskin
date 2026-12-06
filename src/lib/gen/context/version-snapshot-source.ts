import { customerStructuralEditSchema, readGroundedContactLinks, type CustomerStructuralEdit } from "@/lib/builder/customer-intent";

const TYPE = "version-snapshot-source";

export type VersionSnapshotSource = {
  versionId: string;
  filesRevision: string;
  contactFormEdit?: CustomerStructuralEdit;
};

export function isVersionSnapshotRevision(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
}

export function buildVersionSnapshotSourcePart(versionId: string, source: VersionSnapshotSource) {
  return {
    type: TYPE, versionId, sourceVersionId: source.versionId, sourceFilesRevision: source.filesRevision,
    ...(source.contactFormEdit && { contactFormEdit: source.contactFormEdit }),
  };
}

export function readVersionSnapshotSource(uiParts: unknown, versionId: string): VersionSnapshotSource | undefined {
  if (!Array.isArray(uiParts)) return;
  const parts = uiParts.filter((part) => part?.type === TYPE && part.versionId === versionId);
  if (parts.length !== 1) return;
  const { sourceVersionId, sourceFilesRevision, contactFormEdit } = parts[0];
  if (typeof sourceVersionId === "string" && sourceVersionId.length > 0 && isVersionSnapshotRevision(sourceFilesRevision)) {
    const edit = customerStructuralEditSchema.safeParse(contactFormEdit);
    return {
      versionId: sourceVersionId, filesRevision: sourceFilesRevision,
      ...(edit.success && readGroundedContactLinks(edit.data) && { contactFormEdit: edit.data }),
    };
  }
}
